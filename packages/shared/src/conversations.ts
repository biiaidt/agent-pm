import { z } from 'zod';
import {
  KNOWLEDGE_ONE_LINER_MAX_CHARS,
  KnowledgeKindSchema,
  KnowledgePrioritySchema,
  KnowledgeProposalActionSchema,
  KnowledgeSlugSchema,
  deriveOneLiner,
} from './knowledge.js';
import type { RedactionReason } from './redaction.js';
import { AcceptanceCriterionSchema, TaskTypeSchema } from './schemas.js';

// --- APM-46: Project Conversation Archive & Auto-Classification Constants ---

export const CONVERSATION_TOPIC_CATEGORIES = [
  'requirement',
  'bug',
  'decision',
  'question',
  'ops',
  'discussion',
] as const;

export const CONVERSATION_TOPIC_STATUSES = [
  'open',
  'ticketed',
  'resolved',
  'parked',
] as const;

export const CONVERSATION_MESSAGE_SOURCES = ['group', 'home', 'manual'] as const;

export const CONVERSATION_TOPIC_REVISION_ACTIONS = [
  'create',
  'append',
  'merge',
  'replace',
  'status_change',
  'convert_ticket',
  'promote_knowledge',
] as const;

// --- APM-48: Group Chat Real-Time Split & Independent Conversation Routing ---

export const CONVERSATION_CHAT_STATUSES = [
  'active',
  'closed',
  'unbound',
  'failed',
] as const;

export const CONVERSATION_ROUTE_SCENARIOS = [
  'single_topic_new',
  'multi_topic_split',
  'resume_active',
  'rebuild_closed',
  'light_interaction_skip',
] as const;

export const CONVERSATION_ROUTE_STATUSES = [
  'planned',
  'dispatched',
  'sent',
  'skipped',
  'failed',
] as const;

export const CONVERSATION_ROUTE_ACTIONS = [
  'create_new_chat',
  'send_existing_chat',
  'rebuild_new_chat',
  'skip_light_interaction',
  'duplicate_noop',
] as const;

export const CONVERSATION_BINDING_ACTIONS = [
  'bind',
  'rebind',
  'unbind',
  'close',
  'mark_failed',
] as const;

export const CONVERSATION_ROUTE_MAX_ITEMS = 20;
export const CONVERSATION_HANDOFF_SUMMARY_MAX_CHARS = 1200;

export function defaultProjectMainBot(projectId: string): string {
  const clean = String(projectId ?? '').trim().toLowerCase();
  return clean ? `${clean}-main` : 'main';
}

export const CONVERSATION_MAX_BATCH_MESSAGES = 500;
export const CONVERSATION_DEFAULT_CONTEXT_WINDOW = 3;
export const CONVERSATION_MAX_CONTEXT_WINDOW = 20;

// --- Enum Schemas ---

export const ConversationTopicCategorySchema = z.enum(CONVERSATION_TOPIC_CATEGORIES);
export type ConversationTopicCategory = z.infer<typeof ConversationTopicCategorySchema>;

export const ConversationTopicStatusSchema = z.enum(CONVERSATION_TOPIC_STATUSES);
export type ConversationTopicStatus = z.infer<typeof ConversationTopicStatusSchema>;

export const ConversationMessageSourceSchema = z.enum(CONVERSATION_MESSAGE_SOURCES);
export type ConversationMessageSource = z.infer<typeof ConversationMessageSourceSchema>;

export const ConversationTopicRevisionActionSchema = z.enum(CONVERSATION_TOPIC_REVISION_ACTIONS);
export type ConversationTopicRevisionAction = z.infer<typeof ConversationTopicRevisionActionSchema>;

export const ConversationTopicUpsertModeSchema = z.enum(['create', 'append', 'merge', 'replace']);
export type ConversationTopicUpsertMode = z.infer<typeof ConversationTopicUpsertModeSchema>;

export const ConversationChatStatusSchema = z.enum(CONVERSATION_CHAT_STATUSES);
export type ConversationChatStatus = z.infer<typeof ConversationChatStatusSchema>;

export const ConversationRouteScenarioSchema = z.enum(CONVERSATION_ROUTE_SCENARIOS);
export type ConversationRouteScenario = z.infer<typeof ConversationRouteScenarioSchema>;

export const ConversationRouteStatusSchema = z.enum(CONVERSATION_ROUTE_STATUSES);
export type ConversationRouteStatus = z.infer<typeof ConversationRouteStatusSchema>;

export const ConversationRouteActionSchema = z.enum(CONVERSATION_ROUTE_ACTIONS);
export type ConversationRouteAction = z.infer<typeof ConversationRouteActionSchema>;

export const ConversationBindingActionSchema = z.enum(CONVERSATION_BINDING_ACTIONS);
export type ConversationBindingAction = z.infer<typeof ConversationBindingActionSchema>;

// --- Auto-Labeling (0-Token Deterministic Rules) ---

export interface ConversationAutoLabels {
  task_keys: string[];
  categories: ConversationTopicCategory[];
  primary_category: ConversationTopicCategory;
  matched_rules: string[];
}

const TASK_KEY_PATTERN = /\b([A-Z][A-Z0-9]{1,9}-\d{1,6})\b/g;

interface CategoryRule {
  category: ConversationTopicCategory;
  rule: string;
  pattern: RegExp;
}

const AUTO_LABEL_RULES: CategoryRule[] = [
  {
    category: 'bug',
    rule: 'bug_keywords',
    pattern:
      /(?:报错|异常|崩溃|闪退|缺陷|故障|死锁|内存泄漏|回归|修复|白屏|黑框|卡死|失败|\bbug\b|\berror\b|\bcrash\b|\bexception\b|\bfix\b|\b500\b|\b404\b)/i,
  },
  {
    category: 'requirement',
    rule: 'requirement_keywords',
    pattern:
      /(?:需求|新增|支持|功能|特性|改造|对接|优化|开发|增加|实现|接入|\bfeature\b|\brequirement\b|\bfeat\b)/i,
  },
  {
    category: 'decision',
    rule: 'decision_keywords',
    pattern:
      /(?:拍板|决定|定案|约定|红线|规范|选型|原则|边界|统一采用|确认方案|\bdecision\b|\badr\b)/i,
  },
  {
    category: 'ops',
    rule: 'ops_keywords',
    pattern:
      /(?:部署|上线|发版|重启|端口|监控|告警|备份|运维|服务器|证书|域名|launchd|systemd|nginx|docker|\bops\b|\bdeploy\b|\bci\/cd\b)/i,
  },
  {
    category: 'question',
    rule: 'question_keywords',
    pattern:
      /(?:怎么|为什么|请问|疑问|确认一下|是否需要|能否|是不是|\bquestion\b|\bhow to\b|\bwhy\b|[？?]\s*$)/i,
  },
];

export function extractConversationAutoLabels(content: string): ConversationAutoLabels {
  const text = String(content ?? '');

  // 1. Extract task keys (e.g. APM-46, UNINST-12, SV-101)
  const taskKeySet = new Set<string>();
  let match: RegExpExecArray | null;
  TASK_KEY_PATTERN.lastIndex = 0;
  while ((match = TASK_KEY_PATTERN.exec(text)) !== null) {
    const key = match[1].toUpperCase();
    // Skip common non-ticket patterns like UTF-8, HTTP-2, ISO-8601, SHA-256
    if (
      key.startsWith('UTF-') ||
      key.startsWith('ISO-') ||
      key.startsWith('SHA-') ||
      key.startsWith('HTTP-') ||
      key.startsWith('TLS-')
    ) {
      continue;
    }
    taskKeySet.add(key);
  }

  // 2. Match deterministic category rules
  const categories: ConversationTopicCategory[] = [];
  const matchedRules: string[] = [];
  for (const rule of AUTO_LABEL_RULES) {
    if (rule.pattern.test(text)) {
      if (!categories.includes(rule.category)) {
        categories.push(rule.category);
      }
      matchedRules.push(rule.rule);
    }
  }

  if (categories.length === 0) {
    categories.push('discussion');
    matchedRules.push('default_discussion');
  }

  return {
    task_keys: Array.from(taskKeySet),
    categories,
    primary_category: categories[0],
    matched_rules: matchedRules,
  };
}

export function normalizeConversationAutoLabels(raw: unknown): ConversationAutoLabels {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      task_keys: [],
      categories: ['discussion'],
      primary_category: 'discussion',
      matched_rules: [],
    };
  }
  const obj = raw as Record<string, unknown>;
  const validCatSet = new Set<string>(CONVERSATION_TOPIC_CATEGORIES);
  const categories = Array.isArray(obj.categories)
    ? (obj.categories.filter(
        (v): v is ConversationTopicCategory => typeof v === 'string' && validCatSet.has(v),
      ) as ConversationTopicCategory[])
    : [];
  const primary =
    typeof obj.primary_category === 'string' && validCatSet.has(obj.primary_category)
      ? (obj.primary_category as ConversationTopicCategory)
      : categories[0] ?? 'discussion';
  return {
    task_keys: Array.isArray(obj.task_keys)
      ? obj.task_keys.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      : [],
    categories: categories.length > 0 ? categories : [primary],
    primary_category: primary,
    matched_rules: Array.isArray(obj.matched_rules)
      ? obj.matched_rules.filter((v): v is string => typeof v === 'string')
      : [],
  };
}

export function deriveConversationSummaryPreview(
  summary: string,
  title: string,
  maxChars = 220,
): string {
  return deriveOneLiner(summary, title, maxChars);
}

// --- Input Zod Schemas ---

export const ConversationMessageInputSchema = z.object({
  external_msg_id: z.string().trim().min(1).max(200),
  source: ConversationMessageSourceSchema.default('manual'),
  thread_key: z.string().trim().max(200).optional(),
  sender: z.string().trim().min(1).max(160),
  content: z.string().trim().min(1).max(100_000),
  sent_at: z.string().trim().min(1).max(80).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export type ConversationMessageInput = z.infer<typeof ConversationMessageInputSchema>;

export const BatchIngestConversationMessagesSchema = z.object({
  messages: z.array(ConversationMessageInputSchema).min(1).max(CONVERSATION_MAX_BATCH_MESSAGES),
});
export type BatchIngestConversationMessagesInput = z.infer<
  typeof BatchIngestConversationMessagesSchema
>;

export const ConversationTopicMessageLinkInputSchema = z
  .object({
    message_id: z.string().trim().min(1).max(200),
    excerpt: z.string().trim().min(1).max(4000),
    start_offset: z.number().int().min(0).nullable().optional(),
    end_offset: z.number().int().min(0).nullable().optional(),
  })
  .superRefine((data, ctx) => {
    if (
      data.start_offset !== undefined &&
      data.start_offset !== null &&
      data.end_offset !== undefined &&
      data.end_offset !== null &&
      data.end_offset < data.start_offset
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['end_offset'],
        message: 'end_offset must be greater than or equal to start_offset',
      });
    }
  });
export type ConversationTopicMessageLinkInput = z.infer<
  typeof ConversationTopicMessageLinkInputSchema
>;

export const UpsertConversationTopicBaseSchema = z.object({
  topic_id: z.string().trim().min(1).max(120).optional(),
  mode: ConversationTopicUpsertModeSchema.optional(),
  category: ConversationTopicCategorySchema.optional(),
  title: z.string().trim().min(1).max(240).optional(),
  summary: z.string().trim().min(1).max(40_000).optional(),
  status: ConversationTopicStatusSchema.optional(),
  tags: z.array(z.string().trim().min(1).max(60)).max(50).optional(),
  linked_task_keys: z.array(z.string().trim().min(1).max(40)).max(50).optional(),
  message_links: z.array(ConversationTopicMessageLinkInputSchema).max(200).optional(),
  change_summary: z.string().trim().max(1000).optional(),
  target_bot: z.string().trim().min(1).max(120).nullable().optional(),
  orca_chat_id: z.string().trim().min(1).max(200).nullable().optional(),
  chat_title: z.string().trim().min(1).max(240).nullable().optional(),
  chat_status: ConversationChatStatusSchema.nullable().optional(),
  source_group_id: z.string().trim().min(1).max(200).nullable().optional(),
});

export const UpsertConversationTopicSchema = UpsertConversationTopicBaseSchema.superRefine(
  (data, ctx) => {
    if (!data.topic_id) {
      if (!data.category) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['category'],
          message: '"category" is required when creating a new conversation topic',
        });
      }
      if (!data.title) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['title'],
          message: '"title" is required when creating a new conversation topic',
        });
      }
      if (!data.summary) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['summary'],
          message: '"summary" is required when creating a new conversation topic',
        });
      }
    }
  },
);
export type UpsertConversationTopicInput = z.infer<typeof UpsertConversationTopicSchema>;

export const UpdateConversationTopicStatusSchema = z.object({
  status: ConversationTopicStatusSchema,
  change_summary: z.string().trim().max(1000).optional(),
});
export type UpdateConversationTopicStatusInput = z.infer<
  typeof UpdateConversationTopicStatusSchema
>;

export const ConvertTopicToTicketSchema = z.object({
  title: z.string().trim().min(1).max(240).optional(),
  description: z.string().max(50_000).optional(),
  type: TaskTypeSchema.optional(),
  priority: z.number().int().min(0).max(3).optional(),
  status: z.enum(['draft', 'ready']).optional(),
  auto_dispatch: z.boolean().optional(),
  acceptance_criteria: z.array(AcceptanceCriterionSchema).max(50).optional(),
  target_repos: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
  related_to: z.array(z.string().trim().min(1).max(40)).max(50).optional(),
  reporter_name: z.string().trim().min(1).max(120).optional(),
  force_new: z.boolean().optional(),
});
export type ConvertTopicToTicketInput = z.infer<typeof ConvertTopicToTicketSchema>;

export const PromoteTopicToKnowledgeSchema = z.object({
  action: KnowledgeProposalActionSchema.optional(),
  target_slug: KnowledgeSlugSchema.optional(),
  title: z.string().trim().min(1).max(160).optional(),
  kind: KnowledgeKindSchema.optional(),
  priority: KnowledgePrioritySchema.optional(),
  one_liner: z.string().trim().min(1).max(KNOWLEDGE_ONE_LINER_MAX_CHARS).optional(),
  content: z.string().min(1).max(200_000).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(50).optional(),
  rationale: z.string().trim().min(1).max(2000).optional(),
  source_task_keys: z.array(z.string().trim().min(1).max(40)).max(50).optional(),
});
export type PromoteTopicToKnowledgeInput = z.infer<typeof PromoteTopicToKnowledgeSchema>;

export const SearchProjectConversationsQuerySchema = z.object({
  query: z.string().trim().max(500).optional(),
  category: ConversationTopicCategorySchema.optional(),
  status: ConversationTopicStatusSchema.optional(),
  chat_status: ConversationChatStatusSchema.optional(),
  source: ConversationMessageSourceSchema.optional(),
  since: z.string().trim().max(80).optional(),
  until: z.string().trim().max(80).optional(),
  limit: z.number().int().min(1).max(200).optional(),
  offset: z.number().int().min(0).optional(),
});
export type SearchProjectConversationsQuery = z.infer<
  typeof SearchProjectConversationsQuerySchema
>;

export const ListConversationTopicsQuerySchema = z.object({
  query: z.string().trim().max(500).optional(),
  category: ConversationTopicCategorySchema.optional(),
  status: ConversationTopicStatusSchema.optional(),
  chat_status: ConversationChatStatusSchema.optional(),
  source: ConversationMessageSourceSchema.optional(),
  limit: z.number().int().min(1).max(200).optional(),
  offset: z.number().int().min(0).optional(),
});
export type ListConversationTopicsQuery = z.infer<typeof ListConversationTopicsQuerySchema>;

export const ListConversationMessagesQuerySchema = z.object({
  source: ConversationMessageSourceSchema.optional(),
  thread_key: z.string().trim().max(200).optional(),
  since: z.string().trim().max(80).optional(),
  until: z.string().trim().max(80).optional(),
  unlinked_only: z.boolean().optional(),
  limit: z.number().int().min(1).max(500).optional(),
  offset: z.number().int().min(0).optional(),
});
export type ListConversationMessagesQuery = z.infer<typeof ListConversationMessagesQuerySchema>;

export const GetConversationTopicQuerySchema = z.object({
  include_messages: z.boolean().optional(),
  include_revisions: z.boolean().optional(),
  include_routes: z.boolean().optional(),
  context_message_id: z.string().trim().min(1).max(200).optional(),
  context_window: z.number().int().min(0).max(CONVERSATION_MAX_CONTEXT_WINDOW).optional(),
});
export type GetConversationTopicQuery = z.infer<typeof GetConversationTopicQuerySchema>;

// --- APM-48 Input Zod Schemas ---

export const ManageTopicChatBindingBaseSchema = z.object({
  action: ConversationBindingActionSchema.default('bind'),
  target_bot: z.string().trim().min(1).max(120).optional(),
  orca_chat_id: z.string().trim().min(1).max(200).nullable().optional(),
  chat_title: z.string().trim().min(1).max(240).nullable().optional(),
  source_group_id: z.string().trim().min(1).max(200).nullable().optional(),
  reason: z.string().trim().max(1000).optional(),
});

export const ManageTopicChatBindingSchema = ManageTopicChatBindingBaseSchema.superRefine(
  (data, ctx) => {
    if ((data.action === 'bind' || data.action === 'rebind') && !data.orca_chat_id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['orca_chat_id'],
        message: `"orca_chat_id" is required for binding action "${data.action}"`,
      });
    }
  },
);
export type ManageTopicChatBindingInput = z.infer<typeof ManageTopicChatBindingSchema>;

export const GroupRouteSplitItemSchema = z
  .object({
    topic_id: z.string().trim().min(1).max(120).optional(),
    title: z.string().trim().min(1).max(240).optional(),
    category: ConversationTopicCategorySchema.optional(),
    summary: z.string().trim().min(1).max(40_000).optional(),
    tags: z.array(z.string().trim().min(1).max(60)).max(50).optional(),
    excerpt: z.string().trim().min(1).max(4000),
    start_offset: z.number().int().min(0).nullable().optional(),
    end_offset: z.number().int().min(0).nullable().optional(),
    target_bot: z.string().trim().min(1).max(120).optional(),
    chat_title: z.string().trim().min(1).max(240).optional(),
    skip_light_interaction: z.boolean().optional(),
    skip_reason: z.string().trim().max(500).optional(),
    force_rebuild: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
    if (
      data.start_offset !== undefined &&
      data.start_offset !== null &&
      data.end_offset !== undefined &&
      data.end_offset !== null &&
      data.end_offset < data.start_offset
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['end_offset'],
        message: 'end_offset must be greater than or equal to start_offset',
      });
    }
    if (!data.skip_light_interaction && !data.topic_id && !data.title) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['title'],
        message: 'Either "topic_id" or "title" is required unless skip_light_interaction is true',
      });
    }
  });
export type GroupRouteSplitItemInput = z.infer<typeof GroupRouteSplitItemSchema>;

export const PlanGroupConversationRouteBaseSchema = z.object({
  source: ConversationMessageSourceSchema,
  source_group_id: z.string().trim().min(1).max(200),
  source_message_id: z.string().trim().min(1).max(200),
  sender: z.string().trim().min(1).max(160).optional(),
  raw_content: z.string().trim().min(1).max(100_000).optional(),
  sent_at: z.string().trim().min(1).max(80).optional(),
  target_bot: z.string().trim().min(1).max(120).optional(),
  dry_run: z.boolean().optional(),
  retry_failed: z.boolean().optional(),
  allow_additional_topic: z.boolean().optional(),
  items: z.array(GroupRouteSplitItemSchema).min(1).max(CONVERSATION_ROUTE_MAX_ITEMS),
});
export const PlanGroupConversationRouteSchema = PlanGroupConversationRouteBaseSchema;
export type PlanGroupConversationRouteInput = z.infer<typeof PlanGroupConversationRouteSchema>;

export const RecordConversationRouteResultSchema = z.object({
  status: z.enum(['dispatched', 'sent', 'failed', 'skipped']),
  orca_chat_id: z.string().trim().min(1).max(200).nullable().optional(),
  chat_title: z.string().trim().min(1).max(240).nullable().optional(),
  target_bot: z.string().trim().min(1).max(120).nullable().optional(),
  retry_count: z.number().int().min(0).max(20).optional(),
  error_message: z.string().trim().max(4000).nullable().optional(),
  receipt: z.record(z.string(), z.unknown()).nullable().optional(),
  mark_chat_closed: z.boolean().optional(),
});
export type RecordConversationRouteResultInput = z.infer<
  typeof RecordConversationRouteResultSchema
>;

export const ListConversationRoutesQuerySchema = z.object({
  topic_id: z.string().trim().min(1).max(120).optional(),
  source_group_id: z.string().trim().min(1).max(200).optional(),
  source_message_id: z.string().trim().min(1).max(200).optional(),
  scenario: ConversationRouteScenarioSchema.optional(),
  status: ConversationRouteStatusSchema.optional(),
  target_bot: z.string().trim().min(1).max(120).optional(),
  limit: z.number().int().min(1).max(200).optional(),
  offset: z.number().int().min(0).optional(),
});
export type ListConversationRoutesQuery = z.infer<typeof ListConversationRoutesQuerySchema>;

// --- DTO Types ---

export interface ConversationMessageDTO {
  id: string;
  project_id: string;
  external_msg_id: string;
  source: ConversationMessageSource;
  thread_key: string;
  sender: string;
  content: string;
  sent_at: string;
  auto_labels: ConversationAutoLabels;
  metadata: Record<string, unknown>;
  redaction_reasons: RedactionReason[];
  topic_ids: string[];
  created_at: string;
}

export interface ConversationMessageSnippetDTO {
  id: string;
  project_id: string;
  external_msg_id: string;
  source: ConversationMessageSource;
  thread_key: string;
  sender: string;
  sent_at: string;
  snippet: string;
  auto_labels: ConversationAutoLabels;
  topic_ids: string[];
  score?: number;
}

export interface ConversationTopicSummaryDTO {
  id: string;
  project_id: string;
  category: ConversationTopicCategory;
  title: string;
  summary_preview: string;
  status: ConversationTopicStatus;
  version: number;
  tags: string[];
  linked_task_keys: string[];
  linked_task_urls: string[];
  linked_knowledge_proposal_id: string | null;
  message_count: number;
  sources: ConversationMessageSource[];
  target_bot: string | null;
  orca_chat_id: string | null;
  chat_title: string | null;
  chat_status: ConversationChatStatus | null;
  source_group_id: string | null;
  chat_bound_at: string | null;
  chat_closed_at: string | null;
  last_routed_at: string | null;
  snippet?: string;
  matched_fields?: string[];
  score?: number;
  created_by_role: string;
  created_by_name: string;
  updated_by_role: string;
  updated_by_name: string;
  created_at: string;
  updated_at: string;
}

export interface ConversationTopicLinkedMessageDTO {
  link_id: string;
  message_id: string;
  external_msg_id: string;
  source: ConversationMessageSource;
  thread_key: string;
  sender: string;
  sent_at: string;
  excerpt: string;
  start_offset: number | null;
  end_offset: number | null;
  content: string;
  auto_labels: ConversationAutoLabels;
  redaction_reasons: RedactionReason[];
  linked_at: string;
}

export interface ConversationTopicRevisionDTO {
  id: string;
  project_id: string;
  topic_id: string;
  version: number;
  action: ConversationTopicRevisionAction;
  title: string;
  category: ConversationTopicCategory;
  status: ConversationTopicStatus;
  summary: string;
  change_summary: string;
  linked_task_keys: string[];
  linked_knowledge_proposal_id: string | null;
  actor_role: string;
  actor_name: string;
  actor_user_id: string | null;
  created_at: string;
}

export interface ConversationMessageContextWindowDTO {
  target_message_id: string;
  external_msg_id: string;
  source: ConversationMessageSource;
  thread_key: string;
  window: number;
  before: ConversationMessageDTO[];
  target: ConversationMessageDTO;
  after: ConversationMessageDTO[];
}

export interface ConversationTopicDetailDTO extends ConversationTopicSummaryDTO {
  summary: string;
  redaction_reasons: RedactionReason[];
  messages: ConversationTopicLinkedMessageDTO[];
  revisions: ConversationTopicRevisionDTO[];
  context_window?: ConversationMessageContextWindowDTO | null;
  routes?: ConversationRouteLogDTO[];
}

export interface ConversationTopicChatBindingDTO {
  topic_id: string;
  project_id: string;
  title: string;
  topic_status: ConversationTopicStatus;
  target_bot: string | null;
  orca_chat_id: string | null;
  chat_title: string | null;
  chat_status: ConversationChatStatus | null;
  source_group_id: string | null;
  chat_bound_at: string | null;
  chat_closed_at: string | null;
  last_routed_at: string | null;
  updated_at: string;
}

export interface ConversationRouteLogDTO {
  id: string;
  project_id: string;
  source: ConversationMessageSource;
  source_group_id: string;
  source_message_id: string;
  topic_id: string | null;
  scenario: ConversationRouteScenario;
  action: ConversationRouteAction;
  target_bot: string;
  orca_chat_id: string | null;
  previous_orca_chat_id: string | null;
  chat_title: string | null;
  excerpt: string;
  handoff_summary: string | null;
  status: ConversationRouteStatus;
  retry_count: number;
  error_message: string | null;
  receipt: Record<string, unknown>;
  redaction_reasons: RedactionReason[];
  actor_role: string;
  actor_name: string;
  dispatched_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface PlannedConversationRouteItemDTO {
  route_log_id: string | null;
  idempotent_hit: boolean;
  topic_id: string | null;
  topic_title: string | null;
  topic_created: boolean;
  scenario: ConversationRouteScenario;
  action: ConversationRouteAction;
  target_bot: string;
  orca_chat_id: string | null;
  previous_orca_chat_id: string | null;
  chat_title: string | null;
  excerpt: string;
  handoff_summary: string | null;
  topic_summary: string | null;
  dispatch_body: string | null;
  status: ConversationRouteStatus;
  route_log: ConversationRouteLogDTO | null;
}

export interface PlanGroupConversationRouteResponse {
  project_id: string;
  source: 'group';
  source_group_id: string;
  source_message_id: string;
  dry_run: boolean;
  default_target_bot: string;
  idempotent_hit: boolean;
  routes: PlannedConversationRouteItemDTO[];
}

export interface ListConversationRoutesResponse {
  project_id: string;
  routes: ConversationRouteLogDTO[];
  total: number;
  limit: number;
  offset: number;
}

export interface BatchIngestConversationMessagesResponse {
  project_id: string;
  inserted_count: number;
  skipped_count: number;
  messages: ConversationMessageDTO[];
  skipped_external_ids: string[];
}

export interface SearchProjectConversationsResponse {
  project_id: string;
  query: string;
  topics: ConversationTopicSummaryDTO[];
  message_hits: ConversationMessageSnippetDTO[];
  total_topics: number;
  total_message_hits: number;
}

export interface ListConversationTopicsResponse {
  project_id: string;
  topics: ConversationTopicSummaryDTO[];
  total: number;
  limit: number;
  offset: number;
}

export interface ConversationArchiveStatusDTO {
  project_id: string;
  total_messages: number;
  unlinked_messages: number;
  messages_by_source: Record<ConversationMessageSource, number>;
  total_topics: number;
  topics_by_status: Record<ConversationTopicStatus, number>;
  topics_by_category: Record<ConversationTopicCategory, number>;
  latest_message_sent_at: string | null;
  latest_external_msg_id: string | null;
}
