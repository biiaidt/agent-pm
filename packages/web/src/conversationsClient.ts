import {
  defaultProjectMainBot,
  type ActorRole,
  type ConversationChatStatus,
  type ConversationMessageInput,
  type ConversationMessageSource,
  type ConversationRouteAction,
  type ConversationRouteScenario,
  type ConversationRouteStatus,
  type ConversationTopicCategory,
  type ConversationTopicChatBindingDTO,
  type ConversationTopicDetailDTO,
  type ConversationTopicRevisionAction,
  type ConversationTopicStatus,
  type ConversationTopicSummaryDTO,
  type KnowledgeKind,
  type TaskType,
} from '@agent-pm/shared';
import { ApiError } from './api';

export const CONVERSATION_CATEGORY_LIST: readonly ConversationTopicCategory[] = [
  'requirement',
  'bug',
  'decision',
  'question',
  'ops',
  'discussion',
];

export const CONVERSATION_STATUS_LIST: readonly ConversationTopicStatus[] = [
  'open',
  'ticketed',
  'resolved',
  'parked',
];

export const CONVERSATION_SOURCE_LIST: readonly ConversationMessageSource[] = [
  'group',
  'home',
  'manual',
];

export const CONVERSATION_CHAT_STATUS_LIST: readonly ConversationChatStatus[] = [
  'active',
  'closed',
  'unbound',
  'failed',
];

export interface BadgeMeta {
  label: string;
  bg: string;
  border: string;
  text: string;
  dot: string;
}

export const CONVERSATION_CATEGORY_META: Record<ConversationTopicCategory, BadgeMeta> = {
  requirement: {
    label: '需求',
    bg: 'bg-sky-500/15',
    border: 'border-sky-400/40',
    text: 'text-sky-200',
    dot: 'bg-sky-400',
  },
  bug: {
    label: '缺陷',
    bg: 'bg-rose-500/15',
    border: 'border-rose-400/40',
    text: 'text-rose-200',
    dot: 'bg-rose-400',
  },
  decision: {
    label: '决策',
    bg: 'bg-indigo-500/18',
    border: 'border-indigo-400/45',
    text: 'text-indigo-200',
    dot: 'bg-indigo-400',
  },
  question: {
    label: '疑问',
    bg: 'bg-amber-500/15',
    border: 'border-amber-400/40',
    text: 'text-amber-200',
    dot: 'bg-amber-400',
  },
  ops: {
    label: '运维',
    bg: 'bg-teal-500/15',
    border: 'border-teal-400/40',
    text: 'text-teal-200',
    dot: 'bg-teal-400',
  },
  discussion: {
    label: '讨论',
    bg: 'bg-slate-500/15',
    border: 'border-slate-500/40',
    text: 'text-slate-300',
    dot: 'bg-slate-400',
  },
};

export const CONVERSATION_STATUS_META: Record<ConversationTopicStatus, BadgeMeta> = {
  open: {
    label: '开放中',
    bg: 'bg-sky-500/15',
    border: 'border-sky-500/40',
    text: 'text-sky-300',
    dot: 'bg-sky-400',
  },
  ticketed: {
    label: '已转单',
    bg: 'bg-emerald-500/15',
    border: 'border-emerald-500/40',
    text: 'text-emerald-300',
    dot: 'bg-emerald-400',
  },
  resolved: {
    label: '已解决',
    bg: 'bg-teal-500/15',
    border: 'border-teal-500/40',
    text: 'text-teal-300',
    dot: 'bg-teal-400',
  },
  parked: {
    label: '已搁置',
    bg: 'bg-zinc-500/15',
    border: 'border-zinc-500/40',
    text: 'text-zinc-300',
    dot: 'bg-zinc-400',
  },
};

export const CONVERSATION_SOURCE_META: Record<ConversationMessageSource, BadgeMeta> = {
  group: {
    label: '项目群',
    bg: 'bg-indigo-500/15',
    border: 'border-indigo-400/35',
    text: 'text-indigo-200',
    dot: 'bg-indigo-400',
  },
  home: {
    label: '主控台',
    bg: 'bg-cyan-500/15',
    border: 'border-cyan-400/35',
    text: 'text-cyan-200',
    dot: 'bg-cyan-400',
  },
  manual: {
    label: '手工补录',
    bg: 'bg-amber-500/15',
    border: 'border-amber-400/35',
    text: 'text-amber-200',
    dot: 'bg-amber-400',
  },
};

export const CONVERSATION_CHAT_STATUS_META: Record<ConversationChatStatus, BadgeMeta> = {
  active: {
    label: '活跃绑定',
    bg: 'bg-emerald-500/15',
    border: 'border-emerald-400/45',
    text: 'text-emerald-200',
    dot: 'bg-emerald-400',
  },
  closed: {
    label: '会话已关闭',
    bg: 'bg-zinc-500/15',
    border: 'border-zinc-500/40',
    text: 'text-zinc-300',
    dot: 'bg-zinc-400',
  },
  unbound: {
    label: '未绑定',
    bg: 'bg-slate-500/15',
    border: 'border-slate-500/40',
    text: 'text-slate-300',
    dot: 'bg-slate-400',
  },
  failed: {
    label: '路由异常',
    bg: 'bg-rose-500/15',
    border: 'border-rose-400/45',
    text: 'text-rose-200',
    dot: 'bg-rose-400',
  },
};

export interface RouteActionMeta {
  label: string;
  shortCode: string;
  badgeClass: string;
}

export const CONVERSATION_ROUTE_ACTION_META: Record<
  ConversationRouteAction,
  RouteActionMeta
> = {
  create_new_chat: {
    label: '新建独立对话',
    shortCode: 'create_new',
    badgeClass: 'bg-sky-500/15 border-sky-400/40 text-sky-200',
  },
  send_existing_chat: {
    label: '复用活跃会话',
    shortCode: 'reuse_active',
    badgeClass: 'bg-emerald-500/15 border-emerald-400/40 text-emerald-200',
  },
  rebuild_new_chat: {
    label: '关闭摘要重建',
    shortCode: 'rebuild_closed',
    badgeClass: 'bg-amber-500/15 border-amber-400/40 text-amber-200',
  },
  skip_light_interaction: {
    label: '轻互动跳过',
    shortCode: 'skip_light',
    badgeClass: 'bg-zinc-500/15 border-zinc-500/40 text-zinc-300',
  },
  duplicate_noop: {
    label: '幂等防重跳过',
    shortCode: 'duplicate_noop',
    badgeClass: 'bg-slate-500/15 border-slate-500/40 text-slate-300',
  },
};

export const CONVERSATION_ROUTE_SCENARIO_META: Record<
  ConversationRouteScenario,
  { label: string; badgeClass: string }
> = {
  single_topic_new: {
    label: '单议题新话',
    badgeClass: 'bg-sky-500/12 border-sky-400/35 text-sky-200',
  },
  multi_topic_split: {
    label: '多议题拆条',
    badgeClass: 'bg-indigo-500/15 border-indigo-400/40 text-indigo-200',
  },
  resume_active: {
    label: '续聊活跃会话',
    badgeClass: 'bg-emerald-500/12 border-emerald-400/35 text-emerald-200',
  },
  rebuild_closed: {
    label: '关闭重建会话',
    badgeClass: 'bg-amber-500/12 border-amber-400/35 text-amber-200',
  },
  light_interaction_skip: {
    label: '轻互动直通',
    badgeClass: 'bg-zinc-500/12 border-zinc-500/35 text-zinc-300',
  },
};

export const CONVERSATION_ROUTE_STATUS_META: Record<ConversationRouteStatus, BadgeMeta> = {
  sent: {
    label: '已投递',
    bg: 'bg-emerald-500/15',
    border: 'border-emerald-400/45',
    text: 'text-emerald-200',
    dot: 'bg-emerald-400',
  },
  dispatched: {
    label: '已派发',
    bg: 'bg-sky-500/15',
    border: 'border-sky-400/40',
    text: 'text-sky-200',
    dot: 'bg-sky-400',
  },
  planned: {
    label: '已规划',
    bg: 'bg-indigo-500/15',
    border: 'border-indigo-400/40',
    text: 'text-indigo-200',
    dot: 'bg-indigo-400',
  },
  skipped: {
    label: '已跳过',
    bg: 'bg-zinc-500/15',
    border: 'border-zinc-500/40',
    text: 'text-zinc-300',
    dot: 'bg-zinc-400',
  },
  failed: {
    label: '投递失败',
    bg: 'bg-rose-500/15',
    border: 'border-rose-400/45',
    text: 'text-rose-200',
    dot: 'bg-rose-400',
  },
};

export function resolveEffectiveChatStatus(
  chatStatus: ConversationChatStatus | null | undefined,
): ConversationChatStatus {
  if (
    chatStatus === 'active' ||
    chatStatus === 'closed' ||
    chatStatus === 'unbound' ||
    chatStatus === 'failed'
  ) {
    return chatStatus;
  }
  return 'unbound';
}

export function resolveDisplayTargetBot(
  projectId: string,
  targetBot: string | null | undefined,
): string {
  const clean = targetBot?.trim();
  return clean && clean.length > 0 ? clean : defaultProjectMainBot(projectId);
}

export function getRouteActionMeta(action: string): RouteActionMeta {
  if (action in CONVERSATION_ROUTE_ACTION_META) {
    return CONVERSATION_ROUTE_ACTION_META[action as ConversationRouteAction];
  }
  return {
    label: action,
    shortCode: action,
    badgeClass: 'bg-slate-500/15 border-slate-500/40 text-slate-300',
  };
}

export function getRouteStatusMeta(status: string): BadgeMeta {
  if (status in CONVERSATION_ROUTE_STATUS_META) {
    return CONVERSATION_ROUTE_STATUS_META[status as ConversationRouteStatus];
  }
  if (status === 'succeeded') {
    return CONVERSATION_ROUTE_STATUS_META.sent;
  }
  return {
    label: status,
    bg: 'bg-slate-500/15',
    border: 'border-slate-500/40',
    text: 'text-slate-300',
    dot: 'bg-slate-400',
  };
}

/**
 * AC-3: When switching a topic status to `resolved` or `parked` while it has
 * an `active` independent conversation binding, prompt the user whether to
 * synchronously mark the independent chat as `closed`.
 */
export function shouldPromptLinkedChatClose(
  prevStatus: ConversationTopicStatus,
  nextStatus: ConversationTopicStatus,
  chatStatus: ConversationChatStatus | null | undefined,
): boolean {
  return (
    prevStatus !== nextStatus &&
    (nextStatus === 'resolved' || nextStatus === 'parked') &&
    chatStatus === 'active'
  );
}

export function canManageTopicChatBinding(
  role: ActorRole | '' | null | undefined,
): boolean {
  return canWriteConversationTopics(role);
}

export interface ChatBindingFormValidationResult {
  ok: boolean;
  error?: string;
  payload?: {
    action: 'bind' | 'rebind';
    orca_chat_id: string;
    target_bot: string;
    chat_title?: string | null;
    source_group_id?: string | null;
    reason?: string;
  };
}

export function validateChatBindingForm(input: {
  projectId: string;
  action: 'bind' | 'rebind';
  orcaChatId: string;
  targetBot: string;
  chatTitle: string;
  sourceGroupId: string;
  reason: string;
}): ChatBindingFormValidationResult {
  const cleanChatId = input.orcaChatId.trim();
  if (!cleanChatId) {
    return { ok: false, error: '请填写有效的 orca_chat_id' };
  }
  if (cleanChatId.length > 200) {
    return { ok: false, error: 'orca_chat_id 长度不能超过 200 字符' };
  }
  const cleanBot = input.targetBot.trim() || defaultProjectMainBot(input.projectId);
  if (cleanBot.length > 120) {
    return { ok: false, error: '目标 Bot 名称长度不能超过 120 字符' };
  }
  const cleanTitle = input.chatTitle.trim();
  if (cleanTitle.length > 240) {
    return { ok: false, error: '独立对话标题长度不能超过 240 字符' };
  }
  const cleanGroupId = input.sourceGroupId.trim();
  if (cleanGroupId.length > 200) {
    return { ok: false, error: '来源群聊 ID 长度不能超过 200 字符' };
  }
  const cleanReason = input.reason.trim();
  if (cleanReason.length > 1000) {
    return { ok: false, error: '操作备注长度不能超过 1000 字符' };
  }
  return {
    ok: true,
    payload: {
      action: input.action,
      orca_chat_id: cleanChatId,
      target_bot: cleanBot,
      ...(cleanTitle ? { chat_title: cleanTitle } : {}),
      ...(cleanGroupId ? { source_group_id: cleanGroupId } : {}),
      ...(cleanReason ? { reason: cleanReason } : {}),
    },
  };
}

export function applyBindingUpdateToTopicSummary(
  topic: ConversationTopicSummaryDTO,
  binding: ConversationTopicChatBindingDTO,
): ConversationTopicSummaryDTO {
  if (topic.id !== binding.topic_id || topic.project_id !== binding.project_id) {
    return topic;
  }
  return {
    ...topic,
    status: binding.topic_status,
    target_bot: binding.target_bot,
    orca_chat_id: binding.orca_chat_id,
    chat_title: binding.chat_title,
    chat_status: binding.chat_status,
    source_group_id: binding.source_group_id,
    chat_bound_at: binding.chat_bound_at,
    chat_closed_at: binding.chat_closed_at,
    last_routed_at: binding.last_routed_at,
    updated_at: binding.updated_at,
  };
}

export function applyBindingUpdateToTopicDetail(
  detail: ConversationTopicDetailDTO,
  binding: ConversationTopicChatBindingDTO,
): ConversationTopicDetailDTO {
  if (detail.id !== binding.topic_id || detail.project_id !== binding.project_id) {
    return detail;
  }
  return {
    ...detail,
    status: binding.topic_status,
    target_bot: binding.target_bot,
    orca_chat_id: binding.orca_chat_id,
    chat_title: binding.chat_title,
    chat_status: binding.chat_status,
    source_group_id: binding.source_group_id,
    chat_bound_at: binding.chat_bound_at,
    chat_closed_at: binding.chat_closed_at,
    last_routed_at: binding.last_routed_at,
    updated_at: binding.updated_at,
  };
}

export function mergeTopicDetailPreservingRoutes(
  prev: ConversationTopicDetailDTO | null,
  next: ConversationTopicDetailDTO,
): ConversationTopicDetailDTO {
  if (
    prev &&
    prev.id === next.id &&
    prev.project_id === next.project_id &&
    next.routes === undefined &&
    prev.routes !== undefined
  ) {
    return {
      ...next,
      routes: prev.routes,
    };
  }
  return next;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  const value = String(text ?? '');
  if (!value) return false;
  try {
    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === 'function'
    ) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // fall through to textarea fallback
  }
  if (typeof document === 'undefined') return false;
  try {
    const el = document.createElement('textarea');
    el.value = value;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.opacity = '0';
    el.style.pointerEvents = 'none';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

export const CONVERSATION_REVISION_ACTION_LABELS: Record<
  ConversationTopicRevisionAction,
  { label: string; badgeClass: string }
> = {
  create: {
    label: '新建议题',
    badgeClass: 'bg-sky-500/15 border-sky-400/40 text-sky-200',
  },
  append: {
    label: '追加补充',
    badgeClass: 'bg-cyan-500/15 border-cyan-400/40 text-cyan-200',
  },
  merge: {
    label: '增量合并',
    badgeClass: 'bg-indigo-500/18 border-indigo-400/45 text-indigo-200',
  },
  replace: {
    label: '覆写修订',
    badgeClass: 'bg-amber-500/15 border-amber-400/40 text-amber-200',
  },
  status_change: {
    label: '状态变更',
    badgeClass: 'bg-teal-500/15 border-teal-400/40 text-teal-200',
  },
  convert_ticket: {
    label: '转为 Ticket',
    badgeClass: 'bg-emerald-500/18 border-emerald-400/45 text-emerald-200',
  },
  promote_knowledge: {
    label: '沉淀知识库',
    badgeClass: 'bg-violet-500/18 border-violet-400/45 text-violet-200',
  },
};

/**
 * 4-role RBAC helper for the Web Conversations UI (AC-3):
 * - `admin` and `orchestrator` can execute all write operations in Web UI.
 * - `member` and `worker` are strictly read-only in Web UI (worker can only append messages via API/CLI).
 */
export function canWriteConversationTopics(role: ActorRole | '' | null | undefined): boolean {
  return role === 'admin' || role === 'orchestrator';
}

/**
 * Strict APM-30 project isolation guard for async responses.
 */
export function isConversationResponseForActiveProject(params: {
  expectedProjectId: string;
  activeProjectId: string;
  responseProjectId?: string | null;
  expectedSeq: number;
  currentSeq: number;
  aborted?: boolean;
}): boolean {
  if (params.aborted) return false;
  if (params.expectedSeq !== params.currentSeq) return false;
  if (params.activeProjectId !== params.expectedProjectId) return false;
  if (
    params.responseProjectId !== undefined &&
    params.responseProjectId !== null &&
    params.responseProjectId !== params.expectedProjectId
  ) {
    return false;
  }
  return true;
}

export function defaultTaskTypeForConversationCategory(
  category: ConversationTopicCategory,
): TaskType {
  switch (category) {
    case 'bug':
      return 'bug';
    case 'requirement':
      return 'feature';
    case 'ops':
      return 'chore';
    case 'decision':
    case 'question':
    case 'discussion':
      return 'improvement';
  }
}

export function defaultKnowledgeKindForConversationCategory(
  category: ConversationTopicCategory,
): KnowledgeKind {
  switch (category) {
    case 'decision':
    case 'requirement':
      return 'decision';
    case 'bug':
      return 'pitfall';
    case 'ops':
    case 'question':
    case 'discussion':
      return 'playbook';
  }
}

export function deriveKnowledgeSlugForTopic(topicId: string): string {
  const short = topicId.replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 12) || 'topic';
  return `conv-${short}`;
}

export function buildDefaultTicketDescriptionFromTopic(
  topic: ConversationTopicDetailDTO,
): string {
  const parts: string[] = [
    `> 来源项目对话议题：\`${topic.id}\`（分类：\`${topic.category}\`，版本：v${topic.version}）`,
    '',
    '## 议题摘要',
    topic.summary,
  ];
  if (topic.messages.length > 0) {
    parts.push('', '## 关联对话摘录');
    topic.messages.forEach((m, idx) => {
      parts.push(
        `${idx + 1}. [${m.source}/${m.sender} @ ${m.sent_at}] (${m.external_msg_id}): ${m.excerpt}`,
      );
    });
  }
  return parts.join('\n');
}

export function buildDefaultKnowledgeContentFromTopic(
  topic: ConversationTopicDetailDTO,
): string {
  const parts: string[] = [`# ${topic.title}`, '', topic.summary];
  if (topic.messages.length > 0) {
    parts.push('', '## 原始对话摘录');
    for (const m of topic.messages) {
      parts.push(`- **${m.sender}** (${m.source}, ${m.sent_at}): ${m.excerpt}`);
    }
  }
  parts.push('', `> 来源项目对话议题：\`${topic.id}\`（v${topic.version}）`);
  return parts.join('\n');
}

function stableShortHash(text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export type ManualParseMode = 'auto_split' | 'single';

const SPEAKER_LINE_RE =
  /^(?:\[([^\]]{1,40})\]|([A-Za-z0-9_\u4e00-\u9fa5·.-]{1,28}))\s*[:：]\s*(.+)$/;

/**
 * Parses pasted manual discussion transcript into deterministic, idempotent
 * `ConversationMessageInput[]` items ready for `POST /conversations/messages`.
 */
export function parseManualDiscussionTranscript(options: {
  rawText: string;
  mode: ManualParseMode;
  source: ConversationMessageSource;
  defaultSender: string;
  threadKey?: string;
  idPrefix?: string;
  baseTimeIso?: string;
}): ConversationMessageInput[] {
  const trimmed = options.rawText.trim();
  if (!trimmed) return [];

  const fallbackSender = options.defaultSender.trim() || '人工补录';
  const threadKey = options.threadKey?.trim() || undefined;
  const prefix = (options.idPrefix?.trim() || 'manual').replace(/[^a-zA-Z0-9._-]/g, '-');
  const baseMs = options.baseTimeIso ? Date.parse(options.baseTimeIso) : Date.now();
  const safeBaseMs = Number.isFinite(baseMs) ? baseMs : Date.now();

  if (options.mode === 'single') {
    const hash = stableShortHash(`${fallbackSender}|${threadKey ?? ''}|${trimmed}`);
    return [
      {
        external_msg_id: `${prefix}-${hash}`,
        source: options.source,
        ...(threadKey ? { thread_key: threadKey } : {}),
        sender: fallbackSender,
        content: trimmed,
        sent_at: new Date(safeBaseMs).toISOString(),
      },
    ];
  }

  // auto_split: group speaker-prefixed lines or blank-line paragraphs
  const lines = trimmed.split(/\r?\n/);
  const entries: Array<{ sender: string; contentLines: string[] }> = [];
  let current: { sender: string; contentLines: string[] } | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (!line.trim()) {
      if (current) {
        entries.push(current);
        current = null;
      }
      continue;
    }

    const match = SPEAKER_LINE_RE.exec(line.trim());
    if (match) {
      const candidateSender = (match[1] ?? match[2] ?? '').trim();
      const body = (match[3] ?? '').trim();
      // Guard against URLs like "https://..." or time strings like "10:30"
      const isUrlOrTime =
        /^https?$/i.test(candidateSender) || /^\d{1,2}$/.test(candidateSender);
      if (candidateSender && body && !isUrlOrTime) {
        if (current) entries.push(current);
        current = { sender: candidateSender, contentLines: [body] };
        continue;
      }
    }

    if (!current) {
      current = { sender: fallbackSender, contentLines: [line] };
    } else {
      current.contentLines.push(line);
    }
  }
  if (current) {
    entries.push(current);
  }

  const out: ConversationMessageInput[] = [];
  entries.forEach((entry, idx) => {
    const content = entry.contentLines.join('\n').trim();
    if (!content) return;
    const hash = stableShortHash(
      `${idx}|${entry.sender}|${threadKey ?? ''}|${content}`,
    );
    out.push({
      external_msg_id: `${prefix}-${idx + 1}-${hash}`,
      source: options.source,
      ...(threadKey ? { thread_key: threadKey } : {}),
      sender: entry.sender,
      content,
      sent_at: new Date(safeBaseMs + idx * 1000).toISOString(),
    });
  });
  return out;
}

export interface FormattedConversationApiError {
  kind: 'already_ticketed' | 'ticketed_protected' | 'secret' | 'forbidden' | 'generic';
  message: string;
  linkedTaskKeys?: string[];
  rules?: string[];
}

export function formatConversationApiError(
  err: unknown,
  fallback: string,
): FormattedConversationApiError {
  if (err instanceof ApiError) {
    const details =
      err.details && typeof err.details === 'object'
        ? (err.details as Record<string, unknown>)
        : undefined;
    if (err.code === 'TOPIC_ALREADY_TICKETED') {
      const rawKeys = details?.linked_task_keys;
      const linkedTaskKeys = Array.isArray(rawKeys)
        ? rawKeys.filter((k): k is string => typeof k === 'string')
        : [];
      return {
        kind: 'already_ticketed',
        message: err.message,
        linkedTaskKeys,
      };
    }
    if (err.code === 'TOPIC_TICKETED_PROTECTED') {
      return {
        kind: 'ticketed_protected',
        message: err.message,
      };
    }
    if (err.status === 422 || err.code === 'SECRET_LEAK_DETECTED') {
      const rawRules = details?.rules;
      const rules = Array.isArray(rawRules)
        ? rawRules.filter((r): r is string => typeof r === 'string')
        : [];
      return {
        kind: 'secret',
        message: `检测到疑似敏感密钥被拦截（HTTP 422）：${err.message}`,
        rules,
      };
    }
    if (err.status === 403) {
      return {
        kind: 'forbidden',
        message: `权限不足：${err.message}`,
      };
    }
    return {
      kind: 'generic',
      message: err.message || fallback,
    };
  }
  return {
    kind: 'generic',
    message: err instanceof Error ? err.message : fallback,
  };
}

export function splitCommaTags(raw: string): string[] {
  return raw
    .split(/[,，]/)
    .map((s) => s.trim())
    .filter(Boolean);
}
