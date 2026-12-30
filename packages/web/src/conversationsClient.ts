import type {
  ActorRole,
  ConversationMessageInput,
  ConversationMessageSource,
  ConversationTopicCategory,
  ConversationTopicDetailDTO,
  ConversationTopicRevisionAction,
  ConversationTopicStatus,
  KnowledgeKind,
  TaskType,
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
