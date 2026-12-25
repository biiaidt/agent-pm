import { z } from 'zod';
import type { RedactionReason } from './redaction.js';
import type { ContextCategory } from './schemas.js';

// --- Knowledge Base Constants (APM-25) ---

export const KNOWLEDGE_ONE_LINER_MAX_CHARS = 140;
export const SNAPSHOT_SUMMARY_CONTEXT_INDEX_LIMIT = 20;
export const MAX_PENDING_PROPOSALS_PER_PROJECT = 50;
export const MAX_PROPOSALS_PER_RUN = 5;
export const KNOWLEDGE_PACK_DEFAULT_MAX_CHARS = 8_000;
export const KNOWLEDGE_PACK_MIN_MAX_CHARS = 1_000;
export const KNOWLEDGE_PACK_MAX_MAX_CHARS = 16_000;

// --- Enums & Schemas ---

export const KnowledgeKindSchema = z.enum([
  'redline',
  'topology',
  'pitfall',
  'decision',
  'playbook',
  'glossary',
]);
export type KnowledgeKind = z.infer<typeof KnowledgeKindSchema>;

export const KnowledgeStatusSchema = z.enum(['active', 'deprecated']);
export type KnowledgeStatus = z.infer<typeof KnowledgeStatusSchema>;

export const KnowledgeStatusFilterSchema = z.enum(['active', 'deprecated', 'all']);
export type KnowledgeStatusFilter = z.infer<typeof KnowledgeStatusFilterSchema>;

export const KnowledgeProposalActionSchema = z.enum(['create', 'update', 'deprecate']);
export type KnowledgeProposalAction = z.infer<typeof KnowledgeProposalActionSchema>;

export const KnowledgeProposalStatusSchema = z.enum([
  'pending',
  'approved',
  'rejected',
  'withdrawn',
]);
export type KnowledgeProposalStatus = z.infer<typeof KnowledgeProposalStatusSchema>;

export const KnowledgeProposalDecisionSchema = z.enum(['approve', 'reject']);
export type KnowledgeProposalDecision = z.infer<typeof KnowledgeProposalDecisionSchema>;

export const KnowledgeSlugSchema = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9-_]{0,63}$/, 'slug must match ^[a-z0-9][a-z0-9-_]{0,63}$');

export const KnowledgeAppliesToSchema = z.object({
  repos: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
  modules: z.array(z.string().trim().min(1).max(200)).max(100).optional(),
  capabilities: z.array(z.string().trim().min(1).max(60)).max(50).optional(),
});
export type KnowledgeAppliesToInput = z.infer<typeof KnowledgeAppliesToSchema>;

export interface KnowledgeAppliesTo {
  repos: string[];
  modules: string[];
  capabilities: string[];
}

export const KnowledgePrioritySchema = z.number().int().min(0).max(3);

export const GetProjectContextFiltersSchema = z.object({
  slugs: z.array(z.string().trim().min(1).max(64)).max(100).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(50).optional(),
  category: z
    .enum(['architecture', 'requirements', 'repo_map', 'testing', 'redlines', 'other'])
    .optional(),
  query: z.string().trim().max(500).optional(),
  kind: KnowledgeKindSchema.optional(),
  status: KnowledgeStatusFilterSchema.optional(),
  repos: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
  modules: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
  include_content: z.boolean().optional(),
  limit: z.number().int().min(1).max(200).optional(),
});
export type GetProjectContextFilters = z.infer<typeof GetProjectContextFiltersSchema>;

export const GetTaskKnowledgePackSchema = z
  .object({
    project_id: z.string().trim().min(1).max(60).optional(),
    task_key: z.string().trim().min(1).max(40).optional(),
    query: z.string().trim().max(500).optional(),
    target_repos: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
    modules: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
    max_chars: z.number().int().optional(),
  })
  .superRefine((data, ctx) => {
    if (!data.project_id && !data.task_key) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['project_id'],
        message: 'At least one of "project_id" or "task_key" is required',
      });
    }
  });
export type GetTaskKnowledgePackInput = z.infer<typeof GetTaskKnowledgePackSchema>;

export const ProposeKnowledgeEntrySchema = z
  .object({
    action: KnowledgeProposalActionSchema,
    target_slug: KnowledgeSlugSchema,
    title: z.string().trim().min(1).max(160).optional(),
    kind: KnowledgeKindSchema.optional(),
    category: z
      .enum(['architecture', 'requirements', 'repo_map', 'testing', 'redlines', 'other'])
      .optional(),
    priority: KnowledgePrioritySchema.optional(),
    one_liner: z.string().trim().min(1).max(KNOWLEDGE_ONE_LINER_MAX_CHARS).optional(),
    summary: z.string().trim().min(1).max(500).optional(),
    content: z.string().min(1).max(200_000).optional(),
    tags: z.array(z.string().trim().min(1).max(40)).max(50).optional(),
    applies_to: KnowledgeAppliesToSchema.optional(),
    source_task_keys: z.array(z.string().trim().min(1).max(40)).max(50).optional(),
    superseded_by: KnowledgeSlugSchema.nullable().optional(),
    rationale: z.string().trim().min(1).max(2000),
    source_run_id: z.string().trim().min(1).max(120).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.action === 'create') {
      if (!data.title) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['title'],
          message: '"title" is required when action is "create"',
        });
      }
      if (!data.content || !data.content.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['content'],
          message: '"content" is required when action is "create"',
        });
      }
    }
    if (data.action === 'update') {
      if (!data.content || !data.content.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['content'],
          message: '"content" is required when action is "update"',
        });
      }
    }
  });
export type ProposeKnowledgeEntryInput = z.infer<typeof ProposeKnowledgeEntrySchema>;

export const ReviewKnowledgeCandidateSchema = z
  .object({
    decision: KnowledgeProposalDecisionSchema,
    review_note: z.string().trim().max(2000).optional(),
    title: z.string().trim().min(1).max(160).optional(),
    kind: KnowledgeKindSchema.optional(),
    category: z
      .enum(['architecture', 'requirements', 'repo_map', 'testing', 'redlines', 'other'])
      .optional(),
    priority: KnowledgePrioritySchema.optional(),
    one_liner: z.string().trim().min(1).max(KNOWLEDGE_ONE_LINER_MAX_CHARS).optional(),
    summary: z.string().trim().min(1).max(500).optional(),
    content: z.string().min(1).max(200_000).optional(),
    tags: z.array(z.string().trim().min(1).max(40)).max(50).optional(),
    applies_to: KnowledgeAppliesToSchema.optional(),
    source_task_keys: z.array(z.string().trim().min(1).max(40)).max(50).optional(),
    superseded_by: KnowledgeSlugSchema.nullable().optional(),
  })
  .superRefine((data, ctx) => {
    if (
      data.decision === 'reject' &&
      (!data.review_note || data.review_note.trim().length === 0)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['review_note'],
        message: '"review_note" is required when decision is "reject"',
      });
    }
  });
export type ReviewKnowledgeCandidateInput = z.infer<typeof ReviewKnowledgeCandidateSchema>;

// --- Pure Helpers ---

export function categoryToDefaultKind(category: ContextCategory | string): KnowledgeKind {
  switch (category) {
    case 'redlines':
      return 'redline';
    case 'architecture':
    case 'repo_map':
      return 'topology';
    case 'requirements':
      return 'decision';
    case 'testing':
      return 'playbook';
    default:
      return 'playbook';
  }
}

export function kindToDefaultCategory(kind: KnowledgeKind): ContextCategory {
  switch (kind) {
    case 'redline':
      return 'redlines';
    case 'topology':
      return 'architecture';
    case 'decision':
      return 'requirements';
    case 'pitfall':
    case 'playbook':
    case 'glossary':
      return 'other';
  }
}

export function defaultPriorityForKind(kind: KnowledgeKind): number {
  switch (kind) {
    case 'redline':
      return 0;
    case 'topology':
    case 'pitfall':
      return 1;
    case 'decision':
    case 'playbook':
      return 2;
    case 'glossary':
      return 3;
  }
}

export function deriveOneLiner(
  raw: string | null | undefined,
  fallback = '',
  maxChars = KNOWLEDGE_ONE_LINER_MAX_CHARS,
): string {
  const source = (raw && raw.trim() ? raw : fallback).replace(/\s+/g, ' ').trim();
  if (!source) return '';
  const chars = Array.from(source);
  if (chars.length <= maxChars) {
    return source;
  }
  const cut = Math.max(1, maxChars - 1);
  return `${chars.slice(0, cut).join('').trimEnd()}…`;
}

function dedupeTrimmedList(items: readonly string[] | undefined): string[] {
  if (!items || items.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

export function normalizeAppliesTo(raw: unknown): KnowledgeAppliesTo {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { repos: [], modules: [], capabilities: [] };
  }
  const obj = raw as Record<string, unknown>;
  return {
    repos: Array.isArray(obj.repos)
      ? dedupeTrimmedList(obj.repos.filter((v): v is string => typeof v === 'string'))
      : [],
    modules: Array.isArray(obj.modules)
      ? dedupeTrimmedList(obj.modules.filter((v): v is string => typeof v === 'string'))
      : [],
    capabilities: Array.isArray(obj.capabilities)
      ? dedupeTrimmedList(obj.capabilities.filter((v): v is string => typeof v === 'string'))
      : [],
  };
}

export function normalizeSourceTaskKeys(keys: readonly string[] | undefined): string[] {
  if (!keys || keys.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const k of keys) {
    const norm = k.trim().toUpperCase();
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
  }
  return out;
}

export function clampKnowledgePackMaxChars(raw?: number): number {
  if (raw === undefined || !Number.isFinite(raw)) {
    return KNOWLEDGE_PACK_DEFAULT_MAX_CHARS;
  }
  return Math.min(
    KNOWLEDGE_PACK_MAX_MAX_CHARS,
    Math.max(KNOWLEDGE_PACK_MIN_MAX_CHARS, Math.floor(raw)),
  );
}

export interface HybridSearchTokens {
  ftsTokens: string[];
  shortTokens: string[];
  allTokens: string[];
}

/**
 * Splits a search query into per-token buckets:
 * - >= 3 Unicode code points -> FTS5 trigram MATCH
 * - 1..2 Unicode code points -> parameterized LIKE ESCAPE '\'
 */
export function parseHybridSearchTokens(query: string, maxTokens = 12): HybridSearchTokens {
  const trimmed = query.trim();
  if (!trimmed) {
    return { ftsTokens: [], shortTokens: [], allTokens: [] };
  }
  const rawParts = trimmed.split(/\s+/).filter(Boolean);
  const seen = new Set<string>();
  const ftsTokens: string[] = [];
  const shortTokens: string[] = [];
  const allTokens: string[] = [];

  for (const part of rawParts) {
    if (allTokens.length >= maxTokens) break;
    const clean = part.replace(/\0/g, '').trim();
    if (!clean) continue;
    const dedupeKey = clean.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const cpLen = Array.from(clean).length;
    if (cpLen >= 3) {
      ftsTokens.push(clean);
      allTokens.push(clean);
    } else if (cpLen >= 1) {
      shortTokens.push(clean);
      allTokens.push(clean);
    }
  }

  return { ftsTokens, shortTokens, allTokens };
}

/**
 * Strictly wraps a token in double quotes for FTS5 trigram MATCH so special characters
 * like `-`, `.`, `:`, `/`, `*`, `^`, quotes, or FTS operators (`OR`, `NOT`, `NEAR`)
 * never trigger FTS5 syntax errors.
 */
export function escapeFts5TrigramPhrase(token: string): string {
  const safe = token.replace(/\0/g, '').replace(/"/g, '""');
  return `"${safe}"`;
}

/**
 * Escapes SQL LIKE wildcards (`\`, `%`, `_`) for use with `LIKE ? ESCAPE '\'`.
 */
export function escapeLikePattern(token: string): string {
  return token.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

export function buildKnowledgeSnippet(
  content: string,
  oneLiner: string,
  tokens: readonly string[],
  maxChars = 220,
): string {
  const flat = content.replace(/\r\n?/g, '\n').replace(/\s+/g, ' ').trim();
  if (!flat) {
    return deriveOneLiner(oneLiner, '', maxChars);
  }
  if (tokens.length === 0) {
    return deriveOneLiner(oneLiner || flat, flat, maxChars);
  }

  const lower = flat.toLowerCase();
  let bestPos = -1;
  for (const tok of tokens) {
    const idx = lower.indexOf(tok.toLowerCase());
    if (idx !== -1 && (bestPos === -1 || idx < bestPos)) {
      bestPos = idx;
    }
  }

  if (bestPos === -1) {
    return deriveOneLiner(oneLiner || flat, flat, maxChars);
  }

  const half = Math.floor(maxChars / 2);
  let start = Math.max(0, bestPos - Math.floor(half * 0.6));
  let end = Math.min(flat.length, start + maxChars);
  if (end - start < maxChars && start > 0) {
    start = Math.max(0, end - maxChars);
  }
  const prefix = start > 0 ? '…' : '';
  const suffix = end < flat.length ? '…' : '';
  return `${prefix}${flat.slice(start, end).trim()}${suffix}`;
}

export function normalizeRedlineForDedupe(text: string): string {
  return text
    .toLowerCase()
    .replace(/[`*_#>\-\[\]()（）【】「」『』:：;；,.，。!！?？]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// --- DTO Types ---

export interface ContextCardDTO {
  id: string;
  project_id: string;
  slug: string;
  title: string;
  kind: KnowledgeKind;
  category: ContextCategory;
  status: KnowledgeStatus;
  priority: number;
  one_liner: string;
  summary: string;
  tags: string[];
  applies_to: KnowledgeAppliesTo;
  source_task_keys: string[];
  version: number;
  superseded_by: string | null;
  verified_at: string | null;
  snippet: string;
  content_chars: number;
  matched_fields?: string[];
  score?: number;
  created_at: string;
  updated_at: string;
}

export interface ContextRevisionDTO {
  id: string;
  context_id: string;
  project_id: string;
  slug: string;
  version: number;
  title: string;
  kind: KnowledgeKind;
  category: ContextCategory;
  status: KnowledgeStatus;
  priority: number;
  one_liner: string;
  summary: string;
  content: string;
  tags: string[];
  applies_to: KnowledgeAppliesTo;
  source_task_keys: string[];
  superseded_by: string | null;
  change_type: string;
  change_note: string | null;
  proposal_id: string | null;
  actor_role: string;
  actor_name: string;
  actor_user_id: string | null;
  created_at: string;
}

export interface KnowledgeProposalDTO {
  id: string;
  project_id: string;
  action: KnowledgeProposalAction;
  target_slug: string;
  status: KnowledgeProposalStatus;
  title: string;
  kind: KnowledgeKind;
  category: ContextCategory;
  priority: number;
  one_liner: string;
  summary: string;
  content: string;
  content_sha256: string;
  tags: string[];
  applies_to: KnowledgeAppliesTo;
  source_task_keys: string[];
  superseded_by: string | null;
  rationale: string;
  proposed_by_role: string;
  proposed_by_name: string;
  proposed_by_user_id: string | null;
  source_run_id: string | null;
  reviewed_by_role: string | null;
  reviewed_by_name: string | null;
  reviewed_by_user_id: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  applied_context_id: string | null;
  applied_version: number | null;
  redaction_reasons: RedactionReason[];
  overwritten?: boolean;
  created_at: string;
  updated_at: string;
}

export interface KnowledgeProposalListResponse {
  proposals: KnowledgeProposalDTO[];
  total: number;
  limit: number;
  offset: number;
}

export interface KnowledgePackEntryDTO {
  slug: string;
  title: string;
  kind: KnowledgeKind;
  category: ContextCategory;
  priority: number;
  one_liner: string;
  tags: string[];
  applies_to: KnowledgeAppliesTo;
  version: number;
  verified_at: string | null;
  content: string;
  content_chars: number;
  truncated: boolean;
  relevance_score: number;
}

export interface KnowledgePackIndexCardDTO {
  slug: string;
  title: string;
  kind: KnowledgeKind;
  priority: number;
  one_liner: string;
  tags: string[];
  applies_to: KnowledgeAppliesTo;
  version: number;
  content_chars: number;
}

export interface TaskKnowledgePackBudgetDTO {
  max_chars: number;
  total_used: number;
  l0: { allocated: number; used: number; item_count: number };
  l1: { allocated: number; used: number; item_count: number };
  l2: {
    base_allocated: number;
    rollover: number;
    effective_allocated: number;
    used: number;
    item_count: number;
  };
  l3: { allocated: number; used: number; item_count: number };
}

export interface TaskKnowledgePackDTO {
  project_id: string;
  task_key: string | null;
  max_chars: number;
  total_chars: number;
  fallback_mode: 'repo_targeted' | 'global_relevance_fallback';
  matched_repos: string[];
  budget: TaskKnowledgePackBudgetDTO;
  l0_redlines: {
    project_redlines: string[];
    deduplicated_project_redlines_count: number;
    entries: KnowledgePackEntryDTO[];
  };
  l1_topology: KnowledgePackEntryDTO[];
  l2_relevant: KnowledgePackEntryDTO[];
  l3_index: KnowledgePackIndexCardDTO[];
  omitted_count: number;
  omitted_slugs: string[];
  truncated_slugs: string[];
  truncation_summary: string;
  generated_at: string;
}
