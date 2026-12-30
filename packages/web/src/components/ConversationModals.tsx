import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Bot,
  CheckCircle2,
  GitMerge,
  Link2,
  Loader2,
  MessageSquarePlus,
  Plus,
  PowerOff,
  Send,
  Sparkles,
  Ticket,
  Trash2,
  X,
} from 'lucide-react';
import {
  defaultPriorityForKind,
  type BatchIngestConversationMessagesResponse,
  type ConversationMessageDTO,
  type ConversationMessageSource,
  type ConversationTopicCategory,
  type ConversationTopicChatBindingDTO,
  type ConversationTopicDetailDTO,
  type ConversationTopicStatus,
  type ConversationTopicSummaryDTO,
  type ConversationTopicUpsertMode,
  type KnowledgeKind,
  type KnowledgeProposalDTO,
  type ProjectDTO,
  type TaskDTO,
  type TaskType,
} from '@agent-pm/shared';
import { api } from '../api';
import {
  CONVERSATION_CATEGORY_LIST,
  CONVERSATION_CATEGORY_META,
  CONVERSATION_CHAT_STATUS_META,
  CONVERSATION_SOURCE_LIST,
  CONVERSATION_SOURCE_META,
  CONVERSATION_STATUS_LIST,
  CONVERSATION_STATUS_META,
  buildDefaultKnowledgeContentFromTopic,
  buildDefaultTicketDescriptionFromTopic,
  defaultKnowledgeKindForConversationCategory,
  defaultTaskTypeForConversationCategory,
  deriveKnowledgeSlugForTopic,
  formatConversationApiError,
  parseManualDiscussionTranscript,
  resolveDisplayTargetBot,
  resolveEffectiveChatStatus,
  splitCommaTags,
  validateChatBindingForm,
  type ManualParseMode,
} from '../conversationsClient';
import { KNOWLEDGE_KIND_META } from '../knowledgeDiff';

const KNOWLEDGE_KINDS: KnowledgeKind[] = [
  'redline',
  'topology',
  'pitfall',
  'decision',
  'playbook',
  'glossary',
];

const TASK_TYPES: Array<{ value: TaskType; label: string }> = [
  { value: 'feature', label: '需求 Feature' },
  { value: 'bug', label: '缺陷 Bug' },
  { value: 'improvement', label: '优化 Improvement' },
  { value: 'chore', label: '运维/杂项 Chore' },
];

// --- 1. Manual Paste & Batch Ingest Modal ---

interface ManualIngestModalProps {
  open: boolean;
  project: ProjectDTO;
  defaultSender: string;
  onClose: () => void;
  onIngested: (res: BatchIngestConversationMessagesResponse) => void;
}

export function ManualIngestModal({
  open,
  project,
  defaultSender,
  onClose,
  onIngested,
}: ManualIngestModalProps) {
  const [rawText, setRawText] = useState('');
  const [mode, setMode] = useState<ManualParseMode>('auto_split');
  const [source, setSource] = useState<ConversationMessageSource>('manual');
  const [sender, setSender] = useState(defaultSender || '人工补录');
  const [threadKey, setThreadKey] = useState('');
  const [idPrefix, setIdPrefix] = useState('manual');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Sync default sender only when modal opens fresh with empty sender
  useEffect(() => {
    if (open && !sender.trim() && defaultSender) {
      setSender(defaultSender);
    }
  }, [open, defaultSender, sender]);

  // Clear draft when switching projects (strict APM-30 isolation)
  useEffect(() => {
    setRawText('');
    setThreadKey('');
    setError(null);
  }, [project.id]);

  const parsedPreview = useMemo(
    () =>
      parseManualDiscussionTranscript({
        rawText,
        mode,
        source,
        defaultSender: sender || defaultSender || '人工补录',
        threadKey,
        idPrefix,
      }),
    [rawText, mode, source, sender, defaultSender, threadKey, idPrefix],
  );

  if (!open) return null;

  async function handleSubmit() {
    if (parsedPreview.length === 0) {
      setError('请粘贴至少一条非空讨论内容');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.conversations.ingestMessages(project.id, {
        messages: parsedPreview,
      });
      setRawText('');
      setThreadKey('');
      onIngested(res);
    } catch (err) {
      setError(formatConversationApiError(err, '补录讨论失败').message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      data-testid="conv-manual-ingest-modal"
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[1px] flex items-center justify-center p-3 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[90dvh] overflow-y-auto bg-[#11161f] border border-[#2d394f] rounded-2xl shadow-2xl shadow-black/60 p-4 sm:p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#232c3d]">
          <div className="flex items-center gap-2 min-w-0">
            <MessageSquarePlus className="w-4 h-4 text-sky-400 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-100 truncate">
              手工粘贴补录讨论（幂等批量入库）
            </h3>
          </div>
          <button
            type="button"
            data-testid="conv-manual-ingest-close"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 inline-flex items-center justify-center p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-[#161c28] cursor-pointer"
            aria-label="关闭弹窗"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-slate-400">
              消息来源
            </label>
            <select
              data-testid="conv-ingest-source"
              value={source}
              onChange={(e) => setSource(e.target.value as ConversationMessageSource)}
              className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
            >
              {CONVERSATION_SOURCE_LIST.map((src) => (
                <option key={src} value={src}>
                  {CONVERSATION_SOURCE_META[src].label} ({src})
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-slate-400">
              默认发送者
            </label>
            <input
              data-testid="conv-ingest-sender"
              type="text"
              value={sender}
              onChange={(e) => setSender(e.target.value)}
              placeholder="如：老板 / 产品经理"
              className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
            />
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-slate-400">
              会话线程标识（可选）
            </label>
            <input
              data-testid="conv-ingest-thread"
              type="text"
              value={threadKey}
              onChange={(e) => setThreadKey(e.target.value)}
              placeholder="如：feishu-group-01"
              className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              data-testid="conv-ingest-mode-auto"
              onClick={() => setMode('auto_split')}
              className={`min-h-[44px] md:min-h-0 px-2.5 py-1.5 md:py-1 rounded-lg text-xs border cursor-pointer ${
                mode === 'auto_split'
                  ? 'bg-sky-500/18 border-sky-400/50 text-sky-100 font-medium'
                  : 'bg-[#0b0e14] border-[#232c3d] text-slate-400 hover:text-slate-200'
              }`}
            >
              自动按发言分段
            </button>
            <button
              type="button"
              data-testid="conv-ingest-mode-single"
              onClick={() => setMode('single')}
              className={`min-h-[44px] md:min-h-0 px-2.5 py-1.5 md:py-1 rounded-lg text-xs border cursor-pointer ${
                mode === 'single'
                  ? 'bg-sky-500/18 border-sky-400/50 text-sky-100 font-medium'
                  : 'bg-[#0b0e14] border-[#232c3d] text-slate-400 hover:text-slate-200'
              }`}
            >
              作为单条完整消息
            </button>
          </div>

          <div className="flex items-center gap-2 text-[11px] text-slate-400">
            <span>幂等前缀</span>
            <input
              data-testid="conv-ingest-prefix"
              type="text"
              value={idPrefix}
              onChange={(e) => setIdPrefix(e.target.value)}
              className="w-24 px-2 py-1 rounded bg-[#0b0e14] border border-[#232c3d] font-mono text-[11px] text-slate-200 focus:outline-none focus:border-sky-500/70"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label className="text-[11px] font-medium text-slate-400">
              讨论原文（支持「发送者: 内容」或空行自动分段，后端自动执行 0-Token 规则初标与密钥拦截）
            </label>
            <span
              data-testid="conv-ingest-preview-count"
              className="font-mono text-[11px] text-sky-300 shrink-0 tabular-nums"
            >
              预计入库 {parsedPreview.length} 条
            </span>
          </div>
          <textarea
            data-testid="conv-ingest-textarea"
            rows={8}
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            placeholder={`示例：\n老板：今天上线后发现登录页偶发白屏报错，顺便把新需求对话留存也排期。\n研发：好的，我们先排查登录态问题，同时按 APM-47 拆出前端路由。`}
            className="w-full px-3 py-2.5 rounded-xl bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 placeholder-slate-500 font-mono leading-relaxed focus:outline-none focus:border-sky-500/70 resize-y"
          />
        </div>

        {error && (
          <div
            data-testid="conv-ingest-error"
            className="px-3 py-2 rounded-lg bg-rose-500/12 border border-rose-500/35 text-xs text-rose-200 flex items-start gap-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="break-words">{error}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[#232c3d]">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] md:min-h-0 px-3.5 py-2 md:py-1.5 rounded-lg bg-[#161c28] border border-[#232c3d] text-xs text-slate-300 hover:text-slate-100 cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            data-testid="conv-ingest-submit"
            disabled={submitting || parsedPreview.length === 0}
            onClick={handleSubmit}
            className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-4 py-2 md:py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
          >
            {submitting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Send className="w-3.5 h-3.5" />
            )}
            批量入库（{parsedPreview.length}）
          </button>
        </div>
      </div>
    </div>
  );
}

// --- 2. Single Message N:M Cross-Split & Link Modal ---

interface CrossLinkRowDraft {
  id: string;
  targetMode: 'existing' | 'new';
  topicId: string;
  category: ConversationTopicCategory;
  title: string;
  summary: string;
  excerpt: string;
  startOffset: string;
  endOffset: string;
  changeSummary: string;
}

interface CrossLinkMessageModalProps {
  open: boolean;
  project: ProjectDTO;
  message: ConversationMessageDTO | null;
  topics: ConversationTopicSummaryDTO[];
  onClose: () => void;
  onCompleted: (affectedTopicIds: string[]) => void;
}

function makeCrossLinkRow(
  idx: number,
  defaultTopicId: string,
  defaultExcerpt: string,
): CrossLinkRowDraft {
  return {
    id: `row-${idx}-${Date.now()}`,
    targetMode: defaultTopicId ? 'existing' : 'new',
    topicId: defaultTopicId,
    category: 'requirement',
    title: '',
    summary: '',
    excerpt: defaultExcerpt,
    startOffset: '',
    endOffset: '',
    changeSummary: '',
  };
}

export function CrossLinkMessageModal({
  open,
  project,
  message,
  topics,
  onClose,
  onCompleted,
}: CrossLinkMessageModalProps) {
  const [rows, setRows] = useState<CrossLinkRowDraft[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !message) return;
    setError(null);
    const defaultTopicId = topics[0]?.id ?? '';
    const snippet = message.content.slice(0, 180);
    setRows([makeCrossLinkRow(1, defaultTopicId, snippet)]);
  }, [open, message?.id, project.id]);

  if (!open || !message) return null;

  function updateRow(id: string, patch: Partial<CrossLinkRowDraft>) {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  }

  function addRow() {
    const usedIds = new Set(rows.map((r) => r.topicId).filter(Boolean));
    const nextTopic = topics.find((t) => !usedIds.has(t.id)) ?? topics[0];
    setRows((prev) => [
      ...prev,
      makeCrossLinkRow(prev.length + 1, nextTopic?.id ?? '', message?.content.slice(0, 180) ?? ''),
    ]);
  }

  function removeRow(id: string) {
    setRows((prev) => (prev.length > 1 ? prev.filter((r) => r.id !== id) : prev));
  }

  async function handleSubmit() {
    if (!message) return;
    for (let i = 0; i < rows.length; i += 1) {
      const r = rows[i];
      if (!r.excerpt.trim()) {
        setError(`第 ${i + 1} 条挂载必须填写针对该议题的摘录片段 (excerpt)`);
        return;
      }
      const start = r.startOffset.trim() ? Number(r.startOffset.trim()) : null;
      const end = r.endOffset.trim() ? Number(r.endOffset.trim()) : null;
      if (start !== null && (!Number.isInteger(start) || start < 0)) {
        setError(`第 ${i + 1} 条 start_offset 必须为非负整数`);
        return;
      }
      if (end !== null && (!Number.isInteger(end) || end < 0)) {
        setError(`第 ${i + 1} 条 end_offset 必须为非负整数`);
        return;
      }
      if (start !== null && end !== null && end < start) {
        setError(`第 ${i + 1} 条 end_offset 不能小于 start_offset`);
        return;
      }
      if (r.targetMode === 'existing' && !r.topicId) {
        setError(`第 ${i + 1} 条请选择要挂载的目标议题`);
        return;
      }
      if (r.targetMode === 'new' && (!r.title.trim() || !r.summary.trim())) {
        setError(`第 ${i + 1} 条新建议题必须填写标题与精炼摘要`);
        return;
      }
    }

    setSubmitting(true);
    setError(null);
    const affectedTopicIds: string[] = [];
    try {
      for (const r of rows) {
        const startOffset = r.startOffset.trim() ? Number(r.startOffset.trim()) : null;
        const endOffset = r.endOffset.trim() ? Number(r.endOffset.trim()) : null;
        const linkPayload = [
          {
            message_id: message.id,
            excerpt: r.excerpt.trim(),
            ...(startOffset !== null ? { start_offset: startOffset } : {}),
            ...(endOffset !== null ? { end_offset: endOffset } : {}),
          },
        ];

        if (r.targetMode === 'existing') {
          const res = await api.conversations.mergeTopic(project.id, r.topicId, {
            mode: 'merge',
            summary: r.summary.trim() || undefined,
            message_links: linkPayload,
            change_summary:
              r.changeSummary.trim() || `交叉挂载消息 ${message.external_msg_id}`,
          });
          affectedTopicIds.push(res.topic.id);
        } else {
          const res = await api.conversations.createTopic(project.id, {
            category: r.category,
            title: r.title.trim(),
            summary: r.summary.trim(),
            message_links: linkPayload,
            change_summary:
              r.changeSummary.trim() || `从消息 ${message.external_msg_id} 拆建新议题`,
          });
          affectedTopicIds.push(res.topic.id);
        }
      }
      onCompleted(affectedTopicIds);
    } catch (err) {
      setError(formatConversationApiError(err, '交叉挂载失败').message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      data-testid="conv-crosslink-modal"
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[1px] flex items-center justify-center p-3 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl max-h-[90dvh] overflow-y-auto bg-[#11161f] border border-[#2d394f] rounded-2xl shadow-2xl shadow-black/60 p-4 sm:p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#232c3d]">
          <div className="flex items-center gap-2 min-w-0">
            <Link2 className="w-4 h-4 text-indigo-400 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-100 truncate">
              单消息 N:M 交叉拆分挂载到议题
            </h3>
          </div>
          <button
            type="button"
            data-testid="conv-crosslink-close"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 inline-flex items-center justify-center p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-[#161c28] cursor-pointer"
            aria-label="关闭弹窗"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Original Message Reference */}
        <div className="p-3 rounded-xl bg-[#0b0e14] border border-[#232c3d] space-y-1.5">
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
            <span className="font-semibold text-slate-200">{message.sender}</span>
            <span className="font-mono text-slate-500">{message.external_msg_id}</span>
            <span className="text-slate-500">长度 {message.content.length} 字</span>
          </div>
          <pre className="text-xs text-slate-200 whitespace-pre-wrap break-words font-sans leading-relaxed max-h-32 overflow-y-auto">
            {message.content}
          </pre>
        </div>

        {/* Multi-Target Split Rows */}
        <div className="space-y-3">
          {rows.map((row, idx) => (
            <div
              key={row.id}
              data-testid={`conv-crosslink-row-${idx}`}
              className="p-3.5 rounded-xl bg-[#0e131b] border border-[#232c3d] space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[11px] font-semibold px-2 py-0.5 rounded bg-indigo-500/18 border border-indigo-400/40 text-indigo-200">
                    拆分挂载 #{idx + 1}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      data-testid={`conv-crosslink-mode-existing-${idx}`}
                      disabled={topics.length === 0}
                      onClick={() => updateRow(row.id, { targetMode: 'existing' })}
                      className={`min-h-[36px] md:min-h-0 px-2 py-1 rounded text-[11px] border cursor-pointer disabled:opacity-40 ${
                        row.targetMode === 'existing'
                          ? 'bg-sky-500/18 border-sky-400/50 text-sky-100'
                          : 'bg-[#0b0e14] border-[#232c3d] text-slate-400'
                      }`}
                    >
                      挂入已有议题
                    </button>
                    <button
                      type="button"
                      data-testid={`conv-crosslink-mode-new-${idx}`}
                      onClick={() => updateRow(row.id, { targetMode: 'new' })}
                      className={`min-h-[36px] md:min-h-0 px-2 py-1 rounded text-[11px] border cursor-pointer ${
                        row.targetMode === 'new'
                          ? 'bg-sky-500/18 border-sky-400/50 text-sky-100'
                          : 'bg-[#0b0e14] border-[#232c3d] text-slate-400'
                      }`}
                    >
                      新建议题并挂载
                    </button>
                  </div>
                </div>
                {rows.length > 1 && (
                  <button
                    type="button"
                    onClick={() => removeRow(row.id)}
                    className="inline-flex items-center gap-1 text-[11px] text-rose-300 hover:text-rose-200 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    移除
                  </button>
                )}
              </div>

              {row.targetMode === 'existing' ? (
                <div className="space-y-2">
                  <select
                    data-testid={`conv-crosslink-topic-select-${idx}`}
                    value={row.topicId}
                    onChange={(e) => updateRow(row.id, { topicId: e.target.value })}
                    className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 focus:outline-none focus:border-sky-500/70"
                  >
                    <option value="">选择已有议题...</option>
                    {topics.map((t) => (
                      <option key={t.id} value={t.id}>
                        [{CONVERSATION_CATEGORY_META[t.category].label}] {t.title} (v{t.version})
                      </option>
                    ))}
                  </select>
                  <input
                    data-testid={`conv-crosslink-append-summary-${idx}`}
                    type="text"
                    value={row.summary}
                    onChange={(e) => updateRow(row.id, { summary: e.target.value })}
                    placeholder="可选：增量补充到该议题摘要的内容..."
                    className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
                  />
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <select
                    data-testid={`conv-crosslink-new-category-${idx}`}
                    value={row.category}
                    onChange={(e) =>
                      updateRow(row.id, {
                        category: e.target.value as ConversationTopicCategory,
                      })
                    }
                    className="min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100"
                  >
                    {CONVERSATION_CATEGORY_LIST.map((cat) => (
                      <option key={cat} value={cat}>
                        {CONVERSATION_CATEGORY_META[cat].label} ({cat})
                      </option>
                    ))}
                  </select>
                  <input
                    data-testid={`conv-crosslink-new-title-${idx}`}
                    type="text"
                    value={row.title}
                    onChange={(e) => updateRow(row.id, { title: e.target.value })}
                    placeholder="新议题标题 *"
                    className="sm:col-span-2 min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 placeholder-slate-500"
                  />
                  <textarea
                    data-testid={`conv-crosslink-new-summary-${idx}`}
                    rows={2}
                    value={row.summary}
                    onChange={(e) => updateRow(row.id, { summary: e.target.value })}
                    placeholder="新议题精炼摘要 *"
                    className="sm:col-span-3 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 placeholder-slate-500"
                  />
                </div>
              )}

              <div className="space-y-1.5">
                <label className="block text-[11px] font-medium text-slate-400">
                  针对此议题的专属摘录片段 (excerpt) *
                </label>
                <textarea
                  data-testid={`conv-crosslink-excerpt-${idx}`}
                  rows={2}
                  value={row.excerpt}
                  onChange={(e) => updateRow(row.id, { excerpt: e.target.value })}
                  placeholder="提取原消息中仅与本议题相关的关键片段..."
                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
                />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <input
                  data-testid={`conv-crosslink-start-${idx}`}
                  type="number"
                  min={0}
                  value={row.startOffset}
                  onChange={(e) => updateRow(row.id, { startOffset: e.target.value })}
                  placeholder="start_offset（可选）"
                  className="min-h-[40px] md:min-h-0 px-2.5 py-1 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-200 placeholder-slate-500 font-mono"
                />
                <input
                  data-testid={`conv-crosslink-end-${idx}`}
                  type="number"
                  min={0}
                  value={row.endOffset}
                  onChange={(e) => updateRow(row.id, { endOffset: e.target.value })}
                  placeholder="end_offset（可选）"
                  className="min-h-[40px] md:min-h-0 px-2.5 py-1 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-200 placeholder-slate-500 font-mono"
                />
                <input
                  type="text"
                  value={row.changeSummary}
                  onChange={(e) => updateRow(row.id, { changeSummary: e.target.value })}
                  placeholder="修订备注（可选）"
                  className="col-span-2 min-h-[40px] md:min-h-0 px-2.5 py-1 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-200 placeholder-slate-500"
                />
              </div>
            </div>
          ))}
        </div>

        <button
          type="button"
          data-testid="conv-crosslink-add-row"
          onClick={addRow}
          className="w-full min-h-[44px] md:min-h-0 py-2 rounded-xl border border-dashed border-[#2d394f] text-xs text-sky-300 hover:border-sky-400/60 hover:bg-sky-500/8 inline-flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          再拆分挂载到另一个议题（支持 N:M）
        </button>

        {error && (
          <div
            data-testid="conv-crosslink-error"
            className="px-3 py-2 rounded-lg bg-rose-500/12 border border-rose-500/35 text-xs text-rose-200 flex items-start gap-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="break-words">{error}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[#232c3d]">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] md:min-h-0 px-3.5 py-2 md:py-1.5 rounded-lg bg-[#161c28] border border-[#232c3d] text-xs text-slate-300 hover:text-slate-100 cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            data-testid="conv-crosslink-submit"
            disabled={submitting}
            onClick={handleSubmit}
            className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-4 py-2 md:py-1.5 rounded-lg bg-indigo-500 hover:bg-indigo-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
          >
            {submitting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Link2 className="w-3.5 h-3.5" />
            )}
            确认挂载（{rows.length} 个议题）
          </button>
        </div>
      </div>
    </div>
  );
}

// --- 3. Create / Incremental Merge Topic Modal ---

interface UpsertTopicModalProps {
  open: boolean;
  project: ProjectDTO;
  /** When provided, runs in incremental append/merge/replace mode on this existing topic */
  existingTopic: ConversationTopicDetailDTO | null;
  availableMessages: ConversationMessageDTO[];
  onClose: () => void;
  onSaved: (saved: ConversationTopicDetailDTO) => void;
}

export function UpsertTopicModal({
  open,
  project,
  existingTopic,
  availableMessages,
  onClose,
  onSaved,
}: UpsertTopicModalProps) {
  const isEdit = Boolean(existingTopic);
  const [mode, setMode] = useState<ConversationTopicUpsertMode>('merge');
  const [category, setCategory] = useState<ConversationTopicCategory>('requirement');
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [status, setStatus] = useState<ConversationTopicStatus>('open');
  const [tagsText, setTagsText] = useState('');
  const [taskKeysText, setTaskKeysText] = useState('');
  const [changeSummary, setChangeSummary] = useState('');
  const [linkMessageId, setLinkMessageId] = useState('');
  const [linkExcerpt, setLinkExcerpt] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setLinkMessageId('');
    setLinkExcerpt('');
    setChangeSummary('');
    if (existingTopic) {
      setMode('merge');
      setCategory(existingTopic.category);
      setTitle(existingTopic.title);
      setSummary('');
      setStatus(existingTopic.status);
      setTagsText('');
      setTaskKeysText('');
    } else {
      setMode('create');
      setCategory('requirement');
      setTitle('');
      setSummary('');
      setStatus('open');
      setTagsText('');
      setTaskKeysText('');
    }
  }, [open, existingTopic?.id, existingTopic?.version, project.id]);

  useEffect(() => {
    if (isEdit && existingTopic && mode === 'replace' && !summary) {
      setSummary(existingTopic.summary);
    }
  }, [isEdit, existingTopic, mode]);

  if (!open) return null;

  async function handleSubmit() {
    if (!isEdit && (!title.trim() || !summary.trim())) {
      setError('新建议题请填写标题与精炼摘要');
      return;
    }
    if (linkMessageId && !linkExcerpt.trim()) {
      setError('关联消息时必须填写对应摘录 (excerpt)');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const tags = splitCommaTags(tagsText);
      const linkedTaskKeys = splitCommaTags(taskKeysText).map((k) => k.toUpperCase());
      const messageLinks =
        linkMessageId && linkExcerpt.trim()
          ? [{ message_id: linkMessageId, excerpt: linkExcerpt.trim() }]
          : undefined;

      if (isEdit && existingTopic) {
        const res = await api.conversations.mergeTopic(project.id, existingTopic.id, {
          mode,
          category,
          title: title.trim() || undefined,
          summary: summary.trim() || undefined,
          status,
          tags: tags.length > 0 ? tags : undefined,
          linked_task_keys: linkedTaskKeys.length > 0 ? linkedTaskKeys : undefined,
          message_links: messageLinks,
          change_summary: changeSummary.trim() || undefined,
        });
        onSaved(res.topic);
      } else {
        const res = await api.conversations.createTopic(project.id, {
          category,
          title: title.trim(),
          summary: summary.trim(),
          status,
          tags: tags.length > 0 ? tags : undefined,
          linked_task_keys: linkedTaskKeys.length > 0 ? linkedTaskKeys : undefined,
          message_links: messageLinks,
          change_summary: changeSummary.trim() || undefined,
        });
        onSaved(res.topic);
      }
    } catch (err) {
      setError(formatConversationApiError(err, '保存议题失败').message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      data-testid="conv-upsert-topic-modal"
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[1px] flex items-center justify-center p-3 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[90dvh] overflow-y-auto bg-[#11161f] border border-[#2d394f] rounded-2xl shadow-2xl shadow-black/60 p-4 sm:p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#232c3d]">
          <div className="flex items-center gap-2 min-w-0">
            <GitMerge className="w-4 h-4 text-sky-400 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-100 truncate">
              {isEdit
                ? `增量合并 / 补充议题（v${existingTopic?.version}）`
                : '新建归档议题'}
            </h3>
          </div>
          <button
            type="button"
            data-testid="conv-upsert-topic-close"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 inline-flex items-center justify-center p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-[#161c28] cursor-pointer"
            aria-label="关闭弹窗"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {isEdit && (
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['merge', '增量合并 (merge)'],
                ['append', '追加补充 (append)'],
                ['replace', '覆写修订 (replace)'],
              ] as const
            ).map(([m, label]) => (
              <button
                key={m}
                type="button"
                data-testid={`conv-upsert-mode-${m}`}
                onClick={() => setMode(m)}
                className={`min-h-[40px] md:min-h-0 px-2.5 py-1 rounded-lg text-xs border cursor-pointer ${
                  mode === m
                    ? 'bg-sky-500/18 border-sky-400/50 text-sky-100 font-medium'
                    : 'bg-[#0b0e14] border-[#232c3d] text-slate-400 hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-slate-400">
              议题分类
            </label>
            <select
              data-testid="conv-upsert-category"
              value={category}
              onChange={(e) => setCategory(e.target.value as ConversationTopicCategory)}
              className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100"
            >
              {CONVERSATION_CATEGORY_LIST.map((cat) => (
                <option key={cat} value={cat}>
                  {CONVERSATION_CATEGORY_META[cat].label} ({cat})
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-slate-400">
              议题状态
            </label>
            <select
              data-testid="conv-upsert-status"
              value={status}
              onChange={(e) => setStatus(e.target.value as ConversationTopicStatus)}
              className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100"
            >
              {CONVERSATION_STATUS_LIST.map((st) => (
                <option key={st} value={st}>
                  {CONVERSATION_STATUS_META[st].label} ({st})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="space-y-1">
          <label className="block text-[11px] font-medium text-slate-400">
            议题标题 {!isEdit && '*'}
          </label>
          <input
            data-testid="conv-upsert-title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="简洁描述该议题核心主题..."
            className="w-full min-h-[44px] md:min-h-0 px-3 py-2 md:py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 placeholder-slate-500"
          />
        </div>

        <div className="space-y-1">
          <label className="block text-[11px] font-medium text-slate-400">
            {isEdit
              ? mode === 'replace'
                ? '完整覆写后的精炼摘要（支持 Markdown）'
                : '增量补充摘要内容（自动追加到原摘要末尾，支持 Markdown）'
              : '精炼摘要（支持 Markdown） *'}
          </label>
          <textarea
            data-testid="conv-upsert-summary"
            rows={5}
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder={
              isEdit
                ? '输入本轮讨论的新进展、拍板结论或补充边界...'
                : '归纳背景、结论、待决项...'
            }
            className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 placeholder-slate-500 font-mono leading-relaxed"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-slate-400">
              {isEdit ? '追加标签（逗号分隔）' : '标签（逗号分隔）'}
            </label>
            <input
              data-testid="conv-upsert-tags"
              type="text"
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              placeholder="如：frontend, rbac, archive"
              className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 placeholder-slate-500"
            />
          </div>
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-slate-400">
              {isEdit ? '追加关联单号（逗号分隔）' : '关联单号（逗号分隔）'}
            </label>
            <input
              data-testid="conv-upsert-task-keys"
              type="text"
              value={taskKeysText}
              onChange={(e) => setTaskKeysText(e.target.value)}
              placeholder="如：APM-46, APM-47"
              className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 placeholder-slate-500 font-mono"
            />
          </div>
        </div>

        {availableMessages.length > 0 && (
          <div className="p-3 rounded-xl bg-[#0e131b] border border-[#232c3d] space-y-2">
            <div className="text-[11px] font-medium text-slate-300">
              可选：同步挂载一条原始消息摘录
            </div>
            <select
              data-testid="conv-upsert-link-message"
              value={linkMessageId}
              onChange={(e) => {
                const nextId = e.target.value;
                setLinkMessageId(nextId);
                const msg = availableMessages.find((m) => m.id === nextId);
                if (msg && !linkExcerpt.trim()) {
                  setLinkExcerpt(msg.content.slice(0, 180));
                }
              }}
              className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-200"
            >
              <option value="">不额外挂载消息</option>
              {availableMessages.slice(0, 40).map((m) => (
                <option key={m.id} value={m.id}>
                  [{m.source}] {m.sender}: {m.content.slice(0, 60)}
                </option>
              ))}
            </select>
            {linkMessageId && (
              <textarea
                data-testid="conv-upsert-link-excerpt"
                rows={2}
                value={linkExcerpt}
                onChange={(e) => setLinkExcerpt(e.target.value)}
                placeholder="填写该消息与当前议题相关的摘录 (excerpt) *"
                className="w-full px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 placeholder-slate-500"
              />
            )}
          </div>
        )}

        <div className="space-y-1">
          <label className="block text-[11px] font-medium text-slate-400">
            演进修订说明（记录在版本时间线中，可选）
          </label>
          <input
            data-testid="conv-upsert-change-summary"
            type="text"
            value={changeSummary}
            onChange={(e) => setChangeSummary(e.target.value)}
            placeholder="如：补充移动端抽屉热区拍板结论"
            className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 placeholder-slate-500"
          />
        </div>

        {error && (
          <div className="px-3 py-2 rounded-lg bg-rose-500/12 border border-rose-500/35 text-xs text-rose-200 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="break-words">{error}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[#232c3d]">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] md:min-h-0 px-3.5 py-2 md:py-1.5 rounded-lg bg-[#161c28] border border-[#232c3d] text-xs text-slate-300 hover:text-slate-100 cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            data-testid="conv-upsert-submit"
            disabled={submitting}
            onClick={handleSubmit}
            className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-4 py-2 md:py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
          >
            {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
            {isEdit ? '保存修订' : '创建议题'}
          </button>
        </div>
      </div>
    </div>
  );
}

// --- 4. One-Click Convert Topic to Ticket Modal ---

interface ConvertToTicketModalProps {
  open: boolean;
  project: ProjectDTO;
  topic: ConversationTopicDetailDTO | null;
  onClose: () => void;
  onConverted: (res: {
    topic: ConversationTopicDetailDTO;
    task: TaskDTO;
    task_url: string;
  }) => void;
}

export function ConvertToTicketModal({
  open,
  project,
  topic,
  onClose,
  onConverted,
}: ConvertToTicketModalProps) {
  const [title, setTitle] = useState(() => topic?.title ?? '');
  const [description, setDescription] = useState(() =>
    topic ? buildDefaultTicketDescriptionFromTopic(topic) : '',
  );
  const [type, setType] = useState<TaskType>(() =>
    topic ? defaultTaskTypeForConversationCategory(topic.category) : 'feature',
  );
  const [priority, setPriority] = useState<number>(() =>
    topic?.category === 'bug' ? 1 : 2,
  );
  const [status, setStatus] = useState<'draft' | 'ready'>('ready');
  const [forceNew, setForceNew] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const alreadyTicketed = Boolean(
    topic && (topic.status === 'ticketed' || topic.linked_task_keys.length > 0),
  );

  useEffect(() => {
    if (!open || !topic) return;
    setError(null);
    setTitle(topic.title);
    setDescription(buildDefaultTicketDescriptionFromTopic(topic));
    setType(defaultTaskTypeForConversationCategory(topic.category));
    setPriority(topic.category === 'bug' ? 1 : 2);
    setStatus('ready');
    setForceNew(false);
  }, [open, topic?.id, topic?.version]);

  if (!open || !topic) return null;

  async function handleSubmit() {
    if (!topic) return;
    if (!title.trim()) {
      setError('请填写 Ticket 标题');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.conversations.convertToTicket(project.id, topic.id, {
        title: title.trim(),
        description,
        type,
        priority,
        status,
        force_new: alreadyTicketed ? forceNew : undefined,
      });
      onConverted(res);
    } catch (err) {
      const formatted = formatConversationApiError(err, '转为 Ticket 失败');
      setError(formatted.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      data-testid="conv-convert-ticket-modal"
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[1px] flex items-center justify-center p-3 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[90dvh] overflow-y-auto bg-[#11161f] border border-[#2d394f] rounded-2xl shadow-2xl shadow-black/60 p-4 sm:p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#232c3d]">
          <div className="flex items-center gap-2 min-w-0">
            <Ticket className="w-4 h-4 text-emerald-400 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-100 truncate">
              一键转为 Ticket（创建后直跳 /tasks/:key）
            </h3>
          </div>
          <button
            type="button"
            data-testid="conv-convert-ticket-close"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 inline-flex items-center justify-center p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-[#161c28] cursor-pointer"
            aria-label="关闭弹窗"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {alreadyTicketed && (
          <div className="px-3 py-2.5 rounded-xl bg-amber-500/12 border border-amber-500/35 text-xs text-amber-200 space-y-2">
            <div>
              该议题已关联单号：
              <span className="font-mono font-semibold ml-1">
                {topic.linked_task_keys.join(', ') || 'ticketed'}
              </span>
            </div>
            <label className="inline-flex items-center gap-2 cursor-pointer select-none">
              <input
                data-testid="conv-convert-force-new"
                type="checkbox"
                checked={forceNew}
                onChange={(e) => setForceNew(e.target.checked)}
                className="h-3.5 w-3.5 accent-amber-400"
              />
              <span>仍要额外新建一张关联 Ticket（force_new）</span>
            </label>
          </div>
        )}

        <div className="space-y-1">
          <label className="block text-[11px] font-medium text-slate-400">
            Ticket 标题 *
          </label>
          <input
            data-testid="conv-convert-title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="w-full min-h-[44px] md:min-h-0 px-3 py-2 md:py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-slate-400">类型</label>
            <select
              data-testid="conv-convert-type"
              value={type}
              onChange={(e) => setType(e.target.value as TaskType)}
              className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100"
            >
              {TASK_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-slate-400">优先级</label>
            <select
              data-testid="conv-convert-priority"
              value={priority}
              onChange={(e) => setPriority(Number(e.target.value))}
              className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100"
            >
              <option value={0}>P0 阻塞紧急</option>
              <option value={1}>P1 高优</option>
              <option value={2}>P2 常规</option>
              <option value={3}>P3 低优</option>
            </select>
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-slate-400">初始状态</label>
            <select
              data-testid="conv-convert-status"
              value={status}
              onChange={(e) => setStatus(e.target.value as 'draft' | 'ready')}
              className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100"
            >
              <option value="ready">ready（就绪待派发）</option>
              <option value="draft">draft（草稿）</option>
            </select>
          </div>
        </div>

        <div className="space-y-1">
          <label className="block text-[11px] font-medium text-slate-400">
            任务描述（已自动预填议题摘要与关联对话摘录）
          </label>
          <textarea
            data-testid="conv-convert-description"
            rows={8}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 font-mono leading-relaxed"
          />
        </div>

        {error && (
          <div
            data-testid="conv-convert-error"
            className="px-3 py-2 rounded-lg bg-rose-500/12 border border-rose-500/35 text-xs text-rose-200 flex items-start gap-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="break-words">{error}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[#232c3d]">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] md:min-h-0 px-3.5 py-2 md:py-1.5 rounded-lg bg-[#161c28] border border-[#232c3d] text-xs text-slate-300 hover:text-slate-100 cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            data-testid="conv-convert-submit"
            disabled={submitting || (alreadyTicketed && !forceNew)}
            onClick={handleSubmit}
            className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-4 py-2 md:py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
          >
            {submitting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5" />
            )}
            创建 Ticket 并前往详情
          </button>
        </div>
      </div>
    </div>
  );
}

// --- 5. One-Click Promote Topic to Knowledge Proposal Modal ---

interface PromoteToKnowledgeModalProps {
  open: boolean;
  project: ProjectDTO;
  topic: ConversationTopicDetailDTO | null;
  onClose: () => void;
  onPromoted: (res: {
    topic: ConversationTopicDetailDTO;
    proposal: KnowledgeProposalDTO;
  }) => void;
}

export function PromoteToKnowledgeModal({
  open,
  project,
  topic,
  onClose,
  onPromoted,
}: PromoteToKnowledgeModalProps) {
  const initialKind: KnowledgeKind = topic
    ? defaultKnowledgeKindForConversationCategory(topic.category)
    : 'decision';
  const [targetSlug, setTargetSlug] = useState(() =>
    topic ? deriveKnowledgeSlugForTopic(topic.id) : '',
  );
  const [title, setTitle] = useState(() => topic?.title ?? '');
  const [kind, setKind] = useState<KnowledgeKind>(initialKind);
  const [priority, setPriority] = useState<number>(() =>
    defaultPriorityForKind(initialKind),
  );
  const [oneLiner, setOneLiner] = useState(
    () => (topic ? topic.summary_preview || topic.title : ''),
  );
  const [content, setContent] = useState(() =>
    topic ? buildDefaultKnowledgeContentFromTopic(topic) : '',
  );
  const [tagsText, setTagsText] = useState(() =>
    topic ? topic.tags.join(', ') : '',
  );
  const [rationale, setRationale] = useState(() =>
    topic
      ? `从项目对话议题「${topic.title}」(${topic.id}, v${topic.version}) 沉淀为项目知识库候选`
      : '',
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !topic) return;
    setError(null);
    const defaultKind = defaultKnowledgeKindForConversationCategory(topic.category);
    setTargetSlug(deriveKnowledgeSlugForTopic(topic.id));
    setTitle(topic.title);
    setKind(defaultKind);
    setPriority(defaultPriorityForKind(defaultKind));
    setOneLiner(topic.summary_preview || topic.title);
    setContent(buildDefaultKnowledgeContentFromTopic(topic));
    setTagsText(topic.tags.join(', '));
    setRationale(`从项目对话议题「${topic.title}」(${topic.id}, v${topic.version}) 沉淀为项目知识库候选`);
  }, [open, topic?.id, topic?.version]);

  if (!open || !topic) return null;

  async function handleSubmit() {
    if (!topic) return;
    const cleanSlug = targetSlug.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-_]{0,63}$/.test(cleanSlug)) {
      setError('目标 slug 需以小写字母/数字开头，仅含小写字母、数字、-、_');
      return;
    }
    if (!title.trim() || !content.trim()) {
      setError('请填写知识标题与 Markdown 正文');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.conversations.promoteToKnowledge(project.id, topic.id, {
        action: 'create',
        target_slug: cleanSlug,
        title: title.trim(),
        kind,
        priority,
        one_liner: oneLiner.trim() || undefined,
        content,
        tags: splitCommaTags(tagsText),
        rationale: rationale.trim() || undefined,
      });
      onPromoted(res);
    } catch (err) {
      setError(formatConversationApiError(err, '沉淀知识库候选失败').message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      data-testid="conv-promote-knowledge-modal"
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[1px] flex items-center justify-center p-3 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[90dvh] overflow-y-auto bg-[#11161f] border border-[#2d394f] rounded-2xl shadow-2xl shadow-black/60 p-4 sm:p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#232c3d]">
          <div className="flex items-center gap-2 min-w-0">
            <BookOpen className="w-4 h-4 text-indigo-400 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-100 truncate">
              一键沉淀为项目知识库候选提案
            </h3>
          </div>
          <button
            type="button"
            data-testid="conv-promote-knowledge-close"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 inline-flex items-center justify-center p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-[#161c28] cursor-pointer"
            aria-label="关闭弹窗"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-slate-400">
              目标 Slug *
            </label>
            <input
              data-testid="conv-promote-slug"
              type="text"
              value={targetSlug}
              onChange={(e) => setTargetSlug(e.target.value)}
              className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs font-mono text-slate-100"
            />
          </div>
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-slate-400">
              知识类型
            </label>
            <select
              data-testid="conv-promote-kind"
              value={kind}
              onChange={(e) => {
                const nextKind = e.target.value as KnowledgeKind;
                setKind(nextKind);
                setPriority(defaultPriorityForKind(nextKind));
              }}
              className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100"
            >
              {KNOWLEDGE_KINDS.map((k) => (
                <option key={k} value={k}>
                  {KNOWLEDGE_KIND_META[k].label} ({k})
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-slate-400">
              层级优先级
            </label>
            <select
              data-testid="conv-promote-priority"
              value={priority}
              onChange={(e) => setPriority(Number(e.target.value))}
              className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100"
            >
              <option value={0}>L0 红线 (P0)</option>
              <option value={1}>L1 高优架构/踩坑 (P1)</option>
              <option value={2}>L2 常规约定 (P2)</option>
              <option value={3}>L3 术语参考 (P3)</option>
            </select>
          </div>
        </div>

        <div className="space-y-1">
          <label className="block text-[11px] font-medium text-slate-400">
            知识标题 *
          </label>
          <input
            data-testid="conv-promote-title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100"
          />
        </div>

        <div className="space-y-1">
          <label className="block text-[11px] font-medium text-slate-400">
            一句话摘要 (one_liner)
          </label>
          <input
            data-testid="conv-promote-oneliner"
            type="text"
            value={oneLiner}
            onChange={(e) => setOneLiner(e.target.value)}
            className="w-full min-h-[44px] md:min-h-0 px-3 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100"
          />
        </div>

        <div className="space-y-1">
          <label className="block text-[11px] font-medium text-slate-400">
            Markdown 正文 *
          </label>
          <textarea
            data-testid="conv-promote-content"
            rows={7}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            className="w-full px-3 py-2 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs font-mono text-slate-100 leading-relaxed"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-slate-400">
              标签（逗号分隔）
            </label>
            <input
              type="text"
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100"
            />
          </div>
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-slate-400">
              沉淀理由 (rationale)
            </label>
            <input
              data-testid="conv-promote-rationale"
              type="text"
              value={rationale}
              onChange={(e) => setRationale(e.target.value)}
              className="w-full min-h-[44px] md:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100"
            />
          </div>
        </div>

        {error && (
          <div
            data-testid="conv-promote-error"
            className="px-3 py-2 rounded-lg bg-rose-500/12 border border-rose-500/35 text-xs text-rose-200 flex items-start gap-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="break-words">{error}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[#232c3d]">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] md:min-h-0 px-3.5 py-2 md:py-1.5 rounded-lg bg-[#161c28] border border-[#232c3d] text-xs text-slate-300 hover:text-slate-100 cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            data-testid="conv-promote-submit"
            disabled={submitting}
            onClick={handleSubmit}
            className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-4 py-2 md:py-1.5 rounded-lg bg-indigo-500 hover:bg-indigo-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
          >
            {submitting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Sparkles className="w-3.5 h-3.5" />
            )}
            提交知识库候选
          </button>
        </div>
      </div>
    </div>
  );
}

// --- 6. Manual Bind / Rebind Independent Conversation Modal (APM-49) ---

interface ManageChatBindingModalProps {
  open: boolean;
  project: ProjectDTO;
  topic: ConversationTopicDetailDTO | null;
  onClose: () => void;
  onBound: (binding: ConversationTopicChatBindingDTO, action: 'bind' | 'rebind') => void;
}

export function ManageChatBindingModal({
  open,
  project,
  topic,
  onClose,
  onBound,
}: ManageChatBindingModalProps) {
  const isRebind = Boolean(
    topic && topic.orca_chat_id && topic.chat_status !== 'unbound',
  );
  const [orcaChatId, setOrcaChatId] = useState('');
  const [targetBot, setTargetBot] = useState('');
  const [chatTitle, setChatTitle] = useState('');
  const [sourceGroupId, setSourceGroupId] = useState('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Initialize form ONLY when opening or switching topic/project — never wiped by background updates
  useEffect(() => {
    if (!open || !topic) return;
    setError(null);
    setOrcaChatId(topic.orca_chat_id ?? '');
    setTargetBot(resolveDisplayTargetBot(project.id, topic.target_bot));
    setChatTitle(topic.chat_title ?? topic.title);
    setSourceGroupId(topic.source_group_id ?? '');
    setReason('');
  }, [open, topic?.id, project.id]);

  // Clear draft immediately when switching projects (strict APM-30 isolation)
  useEffect(() => {
    setOrcaChatId('');
    setTargetBot('');
    setChatTitle('');
    setSourceGroupId('');
    setReason('');
    setError(null);
  }, [project.id]);

  if (!open || !topic) return null;

  const effectiveStatus = resolveEffectiveChatStatus(topic.chat_status);
  const statusMeta = CONVERSATION_CHAT_STATUS_META[effectiveStatus];

  async function handleSubmit() {
    if (!topic) return;
    const action: 'bind' | 'rebind' = isRebind ? 'rebind' : 'bind';
    const validation = validateChatBindingForm({
      projectId: project.id,
      action,
      orcaChatId,
      targetBot,
      chatTitle,
      sourceGroupId,
      reason,
    });
    if (!validation.ok || !validation.payload) {
      setError(validation.error ?? '请检查绑定表单参数');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const updated = await api.conversations.manageTopicBinding(
        project.id,
        topic.id,
        validation.payload,
      );
      onBound(updated, action);
    } catch (err) {
      setError(formatConversationApiError(err, '保存独立对话绑定失败').message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      data-testid="conv-binding-modal"
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[1px] flex items-center justify-center p-3 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl max-h-[90dvh] overflow-y-auto bg-[#11161f] border border-[#2d394f] rounded-2xl shadow-2xl shadow-black/60 p-4 sm:p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#232c3d]">
          <div className="flex items-center gap-2 min-w-0">
            <Bot className="w-4 h-4 text-sky-400 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-100 truncate">
              {isRebind ? '换绑独立对话 (rebind)' : '手工绑定独立对话 (bind)'}
            </h3>
          </div>
          <button
            type="button"
            data-testid="conv-binding-modal-close"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 inline-flex items-center justify-center p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-[#161c28] cursor-pointer"
            aria-label="关闭弹窗"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Current binding summary */}
        <div className="p-3 rounded-xl bg-[#0b0e14] border border-[#232c3d] space-y-1.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-slate-200 truncate">{topic.title}</span>
            <span
              className={`text-[10px] font-medium px-2 py-0.5 rounded border ${statusMeta.bg} ${statusMeta.border} ${statusMeta.text}`}
            >
              当前：{statusMeta.label} ({effectiveStatus})
            </span>
          </div>
          <div className="text-[11px] text-slate-400 break-all">
            默认归属主总管：
            <span className="font-mono text-sky-300 ml-1">
              {resolveDisplayTargetBot(project.id, null)}
            </span>
            {topic.orca_chat_id && (
              <>
                {' · '}原会话：
                <span className="font-mono text-slate-300 ml-1">
                  {topic.orca_chat_id}
                </span>
              </>
            )}
          </div>
        </div>

        <div className="space-y-3">
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-slate-400">
              独立对话 ID (orca_chat_id) *
            </label>
            <input
              data-testid="conv-binding-input-chat-id"
              type="text"
              value={orcaChatId}
              onChange={(e) => setOrcaChatId(e.target.value)}
              placeholder="如：chat_agentpm_main_001"
              className="w-full min-h-[44px] md:min-h-0 px-3 py-2 md:py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] font-mono text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-slate-400">
                目标 Bot（默认 {resolveDisplayTargetBot(project.id, null)}）
              </label>
              <input
                data-testid="conv-binding-input-target-bot"
                type="text"
                value={targetBot}
                onChange={(e) => setTargetBot(e.target.value)}
                placeholder={resolveDisplayTargetBot(project.id, null)}
                className="w-full min-h-[44px] md:min-h-0 px-3 py-2 md:py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] font-mono text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-slate-400">
                来源群聊标识（可选）
              </label>
              <input
                data-testid="conv-binding-input-source-group"
                type="text"
                value={sourceGroupId}
                onChange={(e) => setSourceGroupId(e.target.value)}
                placeholder="如：group_agentpm_work"
                className="w-full min-h-[44px] md:min-h-0 px-3 py-2 md:py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] font-mono text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-slate-400">
              独立对话标题 (chat_title)
            </label>
            <input
              data-testid="conv-binding-input-chat-title"
              type="text"
              value={chatTitle}
              onChange={(e) => setChatTitle(e.target.value)}
              placeholder="如：登录页白屏定位与修复专项"
              className="w-full min-h-[44px] md:min-h-0 px-3 py-2 md:py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
            />
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-slate-400">
              变更备注（可选，记入演进修订时间线）
            </label>
            <input
              data-testid="conv-binding-input-reason"
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="如：原独立会话已归档，切换至新主总管会话"
              className="w-full min-h-[44px] md:min-h-0 px-3 py-2 md:py-1.5 rounded-lg bg-[#0b0e14] border border-[#232c3d] text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/70"
            />
          </div>
        </div>

        {error && (
          <div
            data-testid="conv-binding-modal-error"
            className="px-3 py-2 rounded-lg bg-rose-500/12 border border-rose-500/35 text-xs text-rose-200 flex items-start gap-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="break-words">{error}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[#232c3d]">
          <button
            type="button"
            data-testid="conv-binding-modal-cancel"
            onClick={onClose}
            className="min-h-[44px] md:min-h-0 px-3.5 py-2 md:py-1.5 rounded-lg bg-[#161c28] border border-[#232c3d] text-xs text-slate-300 hover:text-slate-100 cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            data-testid="conv-binding-modal-submit"
            disabled={submitting}
            onClick={handleSubmit}
            className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-4 py-2 md:py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
          >
            {submitting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Link2 className="w-3.5 h-3.5" />
            )}
            {isRebind ? '确认换绑并置为活跃' : '确认绑定并置为活跃'}
          </button>
        </div>
      </div>
    </div>
  );
}

// --- 7. Linked Close Confirmation Modal on Topic Resolved / Parked (APM-49 AC-3) ---

interface LinkedChatCloseModalProps {
  open: boolean;
  project: ProjectDTO;
  topic: ConversationTopicDetailDTO | null;
  targetStatus: ConversationTopicStatus | null;
  submitting: boolean;
  error: string | null;
  onConfirmCloseBoth: () => void;
  onConfirmStatusOnly: () => void;
  onCancel: () => void;
}

export function LinkedChatCloseModal({
  open,
  project,
  topic,
  targetStatus,
  submitting,
  error,
  onConfirmCloseBoth,
  onConfirmStatusOnly,
  onCancel,
}: LinkedChatCloseModalProps) {
  if (!open || !topic || !targetStatus) return null;

  const nextStatusMeta = CONVERSATION_STATUS_META[targetStatus];
  const displayBot = resolveDisplayTargetBot(project.id, topic.target_bot);

  return (
    <div
      data-testid="conv-linked-close-modal"
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[1px] flex items-center justify-center p-3 sm:p-4"
      onClick={() => {
        if (!submitting) onCancel();
      }}
    >
      <div
        className="w-full max-w-lg max-h-[90dvh] overflow-y-auto bg-[#11161f] border border-[#2d394f] rounded-2xl shadow-2xl shadow-black/60 p-4 sm:p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#232c3d]">
          <div className="flex items-center gap-2 min-w-0">
            <PowerOff className="w-4 h-4 text-amber-400 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-100 truncate">
              是否同步关闭已绑定的独立对话？
            </h3>
          </div>
          <button
            type="button"
            data-testid="conv-linked-close-x"
            disabled={submitting}
            onClick={onCancel}
            className="min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 inline-flex items-center justify-center p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-[#161c28] cursor-pointer"
            aria-label="关闭弹窗"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-2.5 text-xs text-slate-300 leading-relaxed">
          <p>
            你正在将议题状态切换为{' '}
            <span
              className={`inline-flex items-center px-2 py-0.5 rounded border font-medium ${nextStatusMeta.bg} ${nextStatusMeta.border} ${nextStatusMeta.text}`}
            >
              {nextStatusMeta.label} ({targetStatus})
            </span>
            ，当前议题仍存在 <strong className="text-emerald-300">活跃 (active)</strong>{' '}
            独立对话绑定：
          </p>
          <div className="p-3 rounded-xl bg-[#0b0e14] border border-[#232c3d] space-y-1 text-[11px]">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-slate-400">目标 Bot：</span>
              <span className="font-mono text-sky-300">{displayBot}</span>
            </div>
            {topic.chat_title && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-slate-400">会话标题：</span>
                <span className="text-slate-100 break-words">{topic.chat_title}</span>
              </div>
            )}
            {topic.orca_chat_id && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-slate-400">orca_chat_id：</span>
                <span className="font-mono text-slate-200 break-all">
                  {topic.orca_chat_id}
                </span>
              </div>
            )}
          </div>
          <p className="text-[11px] text-slate-400">
            同步标记为 <span className="font-mono text-zinc-300">closed</span>{' '}
            后，后续若群聊再次重启该议题，路由引擎会自动基于精炼摘要重建新会话。
          </p>
        </div>

        {error && (
          <div
            data-testid="conv-linked-close-error"
            className="px-3 py-2 rounded-lg bg-rose-500/12 border border-rose-500/35 text-xs text-rose-200 flex items-start gap-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="break-words">{error}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[#232c3d]">
          <button
            type="button"
            data-testid="conv-linked-close-cancel"
            disabled={submitting}
            onClick={onCancel}
            className="min-h-[44px] md:min-h-0 px-3 py-2 md:py-1.5 rounded-lg bg-[#161c28] border border-[#232c3d] text-xs text-slate-300 hover:text-slate-100 cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            data-testid="conv-linked-close-status-only"
            disabled={submitting}
            onClick={onConfirmStatusOnly}
            className="min-h-[44px] md:min-h-0 px-3 py-2 md:py-1.5 rounded-lg bg-[#0b0e14] hover:bg-[#161c28] border border-[#2d394f] text-xs text-slate-200 cursor-pointer"
          >
            仅切换议题状态
          </button>
          <button
            type="button"
            data-testid="conv-linked-close-confirm-both"
            disabled={submitting}
            onClick={onConfirmCloseBoth}
            className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1.5 px-3.5 py-2 md:py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-semibold text-xs cursor-pointer"
          >
            {submitting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <PowerOff className="w-3.5 h-3.5" />
            )}
            同步关闭独立对话并更新状态
          </button>
        </div>
      </div>
    </div>
  );
}
