import crypto from 'node:crypto';
import {
  GetProjectContextFiltersSchema,
  GetTaskKnowledgePackSchema,
  MAX_PENDING_PROPOSALS_PER_PROJECT,
  MAX_PROPOSALS_PER_RUN,
  ProposeKnowledgeEntrySchema,
  ReviewKnowledgeCandidateSchema,
  buildKnowledgeSnippet,
  categoryToDefaultKind,
  clampKnowledgePackMaxChars,
  defaultPriorityForKind,
  deriveOneLiner,
  escapeFts5TrigramPhrase,
  escapeLikePattern,
  kindToDefaultCategory,
  mergeRedactionReasons,
  normalizeAppliesTo,
  normalizeRedlineForDedupe,
  normalizeSourceTaskKeys,
  parseHybridSearchTokens,
  redactBody,
  tokenizeText,
  type ContextBlockDTO,
  type ContextCardDTO,
  type ContextCategory,
  type ContextIndexItemDTO,
  type ContextRevisionDTO,
  type GetProjectContextFilters,
  type KnowledgeAppliesTo,
  type KnowledgeKind,
  type KnowledgePackEntryDTO,
  type KnowledgePackIndexCardDTO,
  type KnowledgeProposalAction,
  type KnowledgeProposalDTO,
  type KnowledgeProposalListResponse,
  type KnowledgeProposalStatus,
  type KnowledgeStatus,
  type ProjectDTO,
  type RedactionReason,
  type TaskDTO,
  type TaskKnowledgePackDTO,
} from '@agent-pm/shared';
import type { AuthActor } from './auth.js';
import { parseJson, withImmediateTransaction, type Db } from './db.js';
import { HttpError } from './errors.js';

type Row = Record<string, unknown>;

const KNOWLEDGE_CONTENT_MAX_REDACT_LENGTH = 200_000;

export function sha256Text(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

export function formatAppliesToText(appliesTo: KnowledgeAppliesTo): string {
  return [...appliesTo.repos, ...appliesTo.modules, ...appliesTo.capabilities].join(' ');
}

export function sanitizeKnowledgeText(
  text: string,
  options: { maxLength?: number; truncate?: boolean } = {},
): { text: string; reasons: RedactionReason[] } {
  const res = redactBody(text, {
    maxLength: options.maxLength ?? KNOWLEDGE_CONTENT_MAX_REDACT_LENGTH,
    truncate: options.truncate ?? false,
  });
  return { text: res.text, reasons: res.redaction_reasons };
}

export function toContextIndexItemDTO(
  row: Row,
  options: { summaryMode?: boolean } = {},
): ContextIndexItemDTO {
  const category = String(row.category ?? 'other') as ContextCategory;
  const kind = (row.kind ? String(row.kind) : categoryToDefaultKind(category)) as KnowledgeKind;
  const title = String(row.title);
  const rawSummary = String(row.summary ?? '');
  const rawOneLiner =
    typeof row.one_liner === 'string' && row.one_liner.trim()
      ? row.one_liner.trim()
      : deriveOneLiner(rawSummary, title);

  return {
    id: String(row.id),
    project_id: String(row.project_id),
    slug: String(row.slug),
    title,
    kind,
    category,
    priority: Number.isInteger(Number(row.priority)) ? Number(row.priority) : defaultPriorityForKind(kind),
    // In snapshot summary mode, strictly reuse one_liner (<=140 chars) without duplicate fields
    summary: options.summaryMode ? deriveOneLiner(rawOneLiner, title) : rawSummary,
    tags: parseJson<string[]>(row.tags_json, []),
    version: Number.isInteger(Number(row.version)) && Number(row.version) >= 1 ? Number(row.version) : 1,
    updated_at: String(row.updated_at),
  };
}

export function toContextBlockDTO(row: Row): ContextBlockDTO {
  const base = toContextIndexItemDTO(row, { summaryMode: false });
  const rawOneLiner =
    typeof row.one_liner === 'string' && row.one_liner.trim()
      ? row.one_liner.trim()
      : deriveOneLiner(base.summary, base.title);
  const status = (row.status === 'deprecated' ? 'deprecated' : 'active') as KnowledgeStatus;
  const content = String(row.content ?? '');

  return {
    ...base,
    status,
    one_liner: rawOneLiner,
    applies_to: normalizeAppliesTo(parseJson(row.applies_to_json, {})),
    source_task_keys: normalizeSourceTaskKeys(parseJson<string[]>(row.source_task_keys_json, [])),
    superseded_by:
      row.superseded_by === null || row.superseded_by === undefined
        ? null
        : String(row.superseded_by),
    verified_at:
      row.verified_at === null || row.verified_at === undefined ? null : String(row.verified_at),
    content,
    created_at: String(row.created_at),
  };
}

export function toContextCardDTO(
  block: ContextBlockDTO,
  tokens: readonly string[],
  meta?: { matched_fields?: string[]; score?: number },
): ContextCardDTO {
  return {
    id: block.id,
    project_id: block.project_id,
    slug: block.slug,
    title: block.title,
    kind: block.kind,
    category: block.category,
    status: block.status,
    priority: block.priority,
    one_liner: block.one_liner,
    summary: block.one_liner,
    tags: block.tags,
    applies_to: block.applies_to,
    source_task_keys: block.source_task_keys,
    version: block.version,
    superseded_by: block.superseded_by,
    verified_at: block.verified_at,
    snippet: buildKnowledgeSnippet(block.content, block.one_liner, tokens),
    content_chars: block.content.length,
    ...(meta?.matched_fields && meta.matched_fields.length > 0
      ? { matched_fields: meta.matched_fields }
      : {}),
    ...(meta?.score !== undefined ? { score: Number(meta.score.toFixed(4)) } : {}),
    created_at: block.created_at,
    updated_at: block.updated_at,
  };
}

export function toContextRevisionDTO(row: Row): ContextRevisionDTO {
  return {
    id: String(row.id),
    context_id: String(row.context_id),
    project_id: String(row.project_id),
    slug: String(row.slug),
    version: Number(row.version),
    title: String(row.title),
    kind: String(row.kind) as KnowledgeKind,
    category: String(row.category) as ContextCategory,
    status: (row.status === 'deprecated' ? 'deprecated' : 'active') as KnowledgeStatus,
    priority: Number(row.priority),
    one_liner: String(row.one_liner),
    summary: String(row.summary),
    content: String(row.content),
    tags: parseJson<string[]>(row.tags_json, []),
    applies_to: normalizeAppliesTo(parseJson(row.applies_to_json, {})),
    source_task_keys: normalizeSourceTaskKeys(parseJson<string[]>(row.source_task_keys_json, [])),
    superseded_by:
      row.superseded_by === null || row.superseded_by === undefined
        ? null
        : String(row.superseded_by),
    change_type: String(row.change_type),
    change_note:
      row.change_note === null || row.change_note === undefined ? null : String(row.change_note),
    proposal_id:
      row.proposal_id === null || row.proposal_id === undefined ? null : String(row.proposal_id),
    actor_role: String(row.actor_role),
    actor_name: String(row.actor_name),
    actor_user_id:
      row.actor_user_id === null || row.actor_user_id === undefined
        ? null
        : String(row.actor_user_id),
    created_at: String(row.created_at),
  };
}

export function toKnowledgeProposalDTO(
  row: Row,
  options: { overwritten?: boolean } = {},
): KnowledgeProposalDTO {
  const dto: KnowledgeProposalDTO = {
    id: String(row.id),
    project_id: String(row.project_id),
    action: String(row.action) as KnowledgeProposalAction,
    target_slug: String(row.target_slug),
    status: String(row.status) as KnowledgeProposalStatus,
    title: String(row.title),
    kind: String(row.kind) as KnowledgeKind,
    category: String(row.category) as ContextCategory,
    priority: Number(row.priority),
    one_liner: String(row.one_liner),
    summary: String(row.summary),
    content: String(row.content),
    content_sha256: String(row.content_sha256),
    tags: parseJson<string[]>(row.tags_json, []),
    applies_to: normalizeAppliesTo(parseJson(row.applies_to_json, {})),
    source_task_keys: normalizeSourceTaskKeys(parseJson<string[]>(row.source_task_keys_json, [])),
    superseded_by:
      row.superseded_by === null || row.superseded_by === undefined
        ? null
        : String(row.superseded_by),
    rationale: String(row.rationale ?? ''),
    proposed_by_role: String(row.proposed_by_role),
    proposed_by_name: String(row.proposed_by_name),
    proposed_by_user_id:
      row.proposed_by_user_id === null || row.proposed_by_user_id === undefined
        ? null
        : String(row.proposed_by_user_id),
    source_run_id:
      row.source_run_id === null || row.source_run_id === undefined
        ? null
        : String(row.source_run_id),
    reviewed_by_role:
      row.reviewed_by_role === null || row.reviewed_by_role === undefined
        ? null
        : String(row.reviewed_by_role),
    reviewed_by_name:
      row.reviewed_by_name === null || row.reviewed_by_name === undefined
        ? null
        : String(row.reviewed_by_name),
    reviewed_by_user_id:
      row.reviewed_by_user_id === null || row.reviewed_by_user_id === undefined
        ? null
        : String(row.reviewed_by_user_id),
    reviewed_at:
      row.reviewed_at === null || row.reviewed_at === undefined ? null : String(row.reviewed_at),
    review_note:
      row.review_note === null || row.review_note === undefined ? null : String(row.review_note),
    applied_context_id:
      row.applied_context_id === null || row.applied_context_id === undefined
        ? null
        : String(row.applied_context_id),
    applied_version:
      row.applied_version === null || row.applied_version === undefined
        ? null
        : Number(row.applied_version),
    redaction_reasons: mergeRedactionReasons(parseJson<string[]>(row.redaction_reasons_json, [])),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
  if (options.overwritten !== undefined) {
    dto.overwritten = options.overwritten;
  }
  return dto;
}

// --- Explicit Atomic FTS5 Sync Helpers (must be called inside withImmediateTransaction) ---

export function syncContextFtsRowInTx(db: Db, row: Row): void {
  const contextId = String(row.id);
  db.prepare('DELETE FROM project_contexts_fts WHERE context_id = ?').run(contextId);
  if (String(row.status ?? 'active') !== 'active') {
    return;
  }
  const tags = parseJson<string[]>(row.tags_json, []);
  const appliesTo = normalizeAppliesTo(parseJson(row.applies_to_json, {}));
  db.prepare(
    `INSERT INTO project_contexts_fts
      (context_id, project_id, slug, title, one_liner, tags_text, applies_to_text, content)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    contextId,
    String(row.project_id),
    String(row.slug),
    String(row.title ?? ''),
    String(row.one_liner ?? ''),
    tags.join(' '),
    formatAppliesToText(appliesTo),
    String(row.content ?? ''),
  );
}

export function deleteContextFtsByIdInTx(db: Db, contextId: string): void {
  db.prepare('DELETE FROM project_contexts_fts WHERE context_id = ?').run(contextId);
}

export function deleteProjectContextFtsInTx(db: Db, projectId: string): void {
  db.prepare('DELETE FROM project_contexts_fts WHERE project_id = ?').run(projectId);
}

export function insertContextRevisionInTx(
  db: Db,
  params: {
    contextRow: Row;
    changeType: string;
    changeNote?: string | null;
    proposalId?: string | null;
    actor: AuthActor;
    createdAt: string;
  },
): void {
  const r = params.contextRow;
  db.prepare(
    `INSERT INTO project_context_revisions
      (id, context_id, project_id, slug, version, title, kind, category, status, priority,
       one_liner, summary, content, tags_json, applies_to_json, source_task_keys_json,
       superseded_by, change_type, change_note, proposal_id, actor_role, actor_name,
       actor_user_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    crypto.randomUUID(),
    String(r.id),
    String(r.project_id),
    String(r.slug),
    Number(r.version),
    String(r.title),
    String(r.kind),
    String(r.category),
    String(r.status),
    Number(r.priority),
    String(r.one_liner),
    String(r.summary),
    String(r.content),
    String(r.tags_json ?? '[]'),
    String(r.applies_to_json ?? '{}'),
    String(r.source_task_keys_json ?? '[]'),
    r.superseded_by === null || r.superseded_by === undefined ? null : String(r.superseded_by),
    params.changeType,
    params.changeNote ?? null,
    params.proposalId ?? null,
    params.actor.role,
    params.actor.name,
    params.actor.user_id,
    params.createdAt,
  );
}

// --- Hybrid FTS5 Trigram + Per-Token Short-Term LIKE Search ---

function matchesScopeList(entryItems: readonly string[], filterItems: readonly string[]): boolean {
  if (filterItems.length === 0) return true;
  if (entryItems.length === 0) return false;
  const normalizedFilters = filterItems.map((f) => f.trim().toLowerCase()).filter(Boolean);
  for (const item of entryItems) {
    const lower = item.trim().toLowerCase();
    if (!lower) continue;
    if (lower === '*') return true;
    for (const f of normalizedFilters) {
      if (lower === f || lower.includes(f) || f.includes(lower)) {
        return true;
      }
    }
  }
  return false;
}

function evaluateFieldHits(
  block: ContextBlockDTO,
  tokens: readonly string[],
): { matchedFields: string[]; weightedScore: number } {
  if (tokens.length === 0) {
    return { matchedFields: [], weightedScore: 0 };
  }
  const fields: Array<{ name: string; text: string; weight: number }> = [
    { name: 'slug', text: block.slug.toLowerCase(), weight: 8 },
    { name: 'title', text: block.title.toLowerCase(), weight: 6 },
    { name: 'one_liner', text: block.one_liner.toLowerCase(), weight: 5 },
    { name: 'tags', text: block.tags.join(' ').toLowerCase(), weight: 4 },
    { name: 'applies_to', text: formatAppliesToText(block.applies_to).toLowerCase(), weight: 3 },
    { name: 'content', text: block.content.toLowerCase(), weight: 1 },
  ];

  const matched = new Set<string>();
  let score = 0;
  for (const tok of tokens) {
    const lowerTok = tok.toLowerCase();
    for (const field of fields) {
      if (field.text.includes(lowerTok)) {
        matched.add(field.name);
        score += field.weight;
      }
    }
  }
  return { matchedFields: Array.from(matched), weightedScore: score };
}

function buildLikeClauses(tokens: readonly string[]): { clauses: string[]; params: string[] } {
  const clauses: string[] = [];
  const params: string[] = [];
  for (const tok of tokens) {
    const pattern = `%${escapeLikePattern(tok)}%`;
    clauses.push(
      `(LOWER(c.slug) LIKE LOWER(?) ESCAPE '\\'
        OR LOWER(c.title) LIKE LOWER(?) ESCAPE '\\'
        OR LOWER(c.one_liner) LIKE LOWER(?) ESCAPE '\\'
        OR LOWER(c.tags_json) LIKE LOWER(?) ESCAPE '\\'
        OR LOWER(c.applies_to_json) LIKE LOWER(?) ESCAPE '\\'
        OR LOWER(c.content) LIKE LOWER(?) ESCAPE '\\')`,
    );
    params.push(pattern, pattern, pattern, pattern, pattern, pattern);
  }
  return { clauses, params };
}

export function queryProjectContexts(
  db: Db,
  projectId: string,
  rawFilters: GetProjectContextFilters,
): Array<ContextBlockDTO | ContextCardDTO> {
  const filters = GetProjectContextFiltersSchema.parse(rawFilters);
  const statusFilter = filters.status ?? 'active';
  const includeContent = filters.include_content !== false;
  const query = filters.query?.trim() ?? '';
  const tokens = parseHybridSearchTokens(query);

  type ScoredCandidate = {
    block: ContextBlockDTO;
    rankScore: number;
    matchedFields: string[];
  };

  const candidatesById = new Map<string, ScoredCandidate>();

  if (tokens.allTokens.length === 0) {
    // No text query: direct SQL fetch ordered by legacy-compatible order (category ASC, slug ASC) or priority
    let sql = 'SELECT * FROM project_contexts WHERE project_id = ?';
    const params: Array<string | number> = [projectId];
    if (statusFilter !== 'all') {
      sql += ' AND status = ?';
      params.push(statusFilter);
    }
    sql += ' ORDER BY category ASC, slug ASC';
    const rows = db.prepare(sql).all(...params) as Row[];
    for (const row of rows) {
      const block = toContextBlockDTO(row);
      candidatesById.set(block.id, { block, rankScore: 0, matchedFields: [] });
    }
  } else {
    // 1. Active entries search: FTS5 trigram for >=3 code-point tokens + LIKE ESCAPE '\' for 1..2 code-point tokens
    if (statusFilter === 'active' || statusFilter === 'all') {
      if (tokens.ftsTokens.length > 0) {
        const ftsMatchExpr = tokens.ftsTokens.map(escapeFts5TrigramPhrase).join(' ');
        const shortLike = buildLikeClauses(tokens.shortTokens);
        const whereParts = [
          'f.project_id = ?',
          'c.project_id = ?',
          "c.status = 'active'",
          'project_contexts_fts MATCH ?',
          ...shortLike.clauses,
        ];
        const sql = `
          SELECT c.*, bm25(project_contexts_fts, 0.0, 0.0, 8.0, 6.0, 5.0, 4.0, 3.0, 1.0) AS fts_bm25
          FROM project_contexts_fts f
          JOIN project_contexts c ON c.id = f.context_id
          WHERE ${whereParts.join(' AND ')}
          ORDER BY fts_bm25 ASC, c.priority ASC, c.updated_at DESC
        `;
        const rows = db
          .prepare(sql)
          .all(projectId, projectId, ftsMatchExpr, ...shortLike.params) as Row[];

        for (const row of rows) {
          const block = toContextBlockDTO(row);
          const bm25Raw = Number(row.fts_bm25 ?? 0);
          // bm25 is negative (more negative = better); convert to positive score
          const bm25Score = Math.abs(Number.isFinite(bm25Raw) ? bm25Raw : 0) + 1;
          const fieldHits = evaluateFieldHits(block, tokens.allTokens);
          const combined = bm25Score * 10 + fieldHits.weightedScore + (3 - block.priority) * 0.5;
          candidatesById.set(block.id, {
            block,
            rankScore: combined,
            matchedFields: fieldHits.matchedFields,
          });
        }
      } else if (tokens.shortTokens.length > 0) {
        // Pure 1-2 char short tokens (e.g., "黑框", "红线", "UI") -> parameterized LIKE ESCAPE '\'
        const shortLike = buildLikeClauses(tokens.shortTokens);
        const sql = `
          SELECT c.*
          FROM project_contexts c
          WHERE c.project_id = ? AND c.status = 'active' AND ${shortLike.clauses.join(' AND ')}
          ORDER BY c.priority ASC, c.updated_at DESC
        `;
        const rows = db.prepare(sql).all(projectId, ...shortLike.params) as Row[];
        for (const row of rows) {
          const block = toContextBlockDTO(row);
          const fieldHits = evaluateFieldHits(block, tokens.allTokens);
          const combined = fieldHits.weightedScore + (3 - block.priority) * 0.5;
          candidatesById.set(block.id, {
            block,
            rankScore: combined,
            matchedFields: fieldHits.matchedFields,
          });
        }
      }
    }

    // 2. Deprecated entries search (when explicitly requested via status='deprecated' or 'all')
    if (statusFilter === 'deprecated' || statusFilter === 'all') {
      const allLike = buildLikeClauses(tokens.allTokens);
      const sql = `
        SELECT c.*
        FROM project_contexts c
        WHERE c.project_id = ? AND c.status = 'deprecated' AND ${allLike.clauses.join(' AND ')}
        ORDER BY c.priority ASC, c.updated_at DESC
      `;
      const rows = db.prepare(sql).all(projectId, ...allLike.params) as Row[];
      for (const row of rows) {
        const block = toContextBlockDTO(row);
        if (candidatesById.has(block.id)) continue;
        const fieldHits = evaluateFieldHits(block, tokens.allTokens);
        const combined = fieldHits.weightedScore * 0.8 + (3 - block.priority) * 0.25;
        candidatesById.set(block.id, {
          block,
          rankScore: combined,
          matchedFields: fieldHits.matchedFields,
        });
      }
    }
  }

  let items = Array.from(candidatesById.values());

  // Apply structured metadata filters
  if (filters.category) {
    items = items.filter((item) => item.block.category === filters.category);
  }
  if (filters.kind) {
    items = items.filter((item) => item.block.kind === filters.kind);
  }
  if (filters.slugs && filters.slugs.length > 0) {
    const slugSet = new Set(filters.slugs);
    items = items.filter((item) => slugSet.has(item.block.slug));
  }
  if (filters.tags && filters.tags.length > 0) {
    const tagSet = new Set(filters.tags.map((t) => t.toLowerCase()));
    items = items.filter((item) => item.block.tags.some((t) => tagSet.has(t.toLowerCase())));
  }
  if (filters.repos && filters.repos.length > 0) {
    items = items.filter((item) => matchesScopeList(item.block.applies_to.repos, filters.repos!));
  }
  if (filters.modules && filters.modules.length > 0) {
    items = items.filter((item) =>
      matchesScopeList(item.block.applies_to.modules, filters.modules!),
    );
  }

  // Sort search results by rankScore DESC, then priority ASC, then updated_at DESC
  if (tokens.allTokens.length > 0) {
    items.sort((a, b) => {
      if (b.rankScore !== a.rankScore) return b.rankScore - a.rankScore;
      if (a.block.priority !== b.block.priority) return a.block.priority - b.block.priority;
      return b.block.updated_at.localeCompare(a.block.updated_at);
    });
  }

  if (filters.limit !== undefined) {
    items = items.slice(0, filters.limit);
  }

  if (!includeContent) {
    return items.map((item) =>
      toContextCardDTO(item.block, tokens.allTokens, {
        matched_fields: item.matchedFields,
        score: tokens.allTokens.length > 0 ? item.rankScore : undefined,
      }),
    );
  }

  return items.map((item) => {
    if (tokens.allTokens.length === 0) {
      return item.block;
    }
    return {
      ...item.block,
      snippet: buildKnowledgeSnippet(item.block.content, item.block.one_liner, tokens.allTokens),
      content_chars: item.block.content.length,
      matched_fields: item.matchedFields,
      score: Number(item.rankScore.toFixed(4)),
    };
  });
}

// --- Task Knowledge Pack Builder (Tiered Budget L0/L1/L2/L3) ---

function scoreBlockRelevance(
  block: ContextBlockDTO,
  params: {
    queryTokens: Set<string>;
    shortTerms: readonly string[];
    targetRepos: readonly string[];
    modules: readonly string[];
    capabilities: readonly string[];
  },
): { score: number; repoMatched: boolean; moduleMatched: boolean } {
  const repoMatched =
    params.targetRepos.length > 0 && matchesScopeList(block.applies_to.repos, params.targetRepos);
  const moduleMatched =
    params.modules.length > 0 && matchesScopeList(block.applies_to.modules, params.modules);
  const capMatched =
    params.capabilities.length > 0 &&
    matchesScopeList(block.applies_to.capabilities, params.capabilities);

  let score = 0;

  if (params.queryTokens.size > 0) {
    const metaText = `${block.slug} ${block.title} ${block.one_liner} ${block.tags.join(' ')} ${formatAppliesToText(block.applies_to)}`;
    const metaTokens = tokenizeText(metaText);
    const contentTokens = tokenizeText(block.content.slice(0, 8000));

    let metaHits = 0;
    let contentHits = 0;
    for (const qTok of params.queryTokens) {
      if (metaTokens.has(qTok)) metaHits += 1;
      else if (contentTokens.has(qTok)) contentHits += 1;
    }
    const denom = Math.max(1, Math.min(params.queryTokens.size, 24));
    score += (metaHits * 3.0 + contentHits * 1.2) / denom;
  }

  if (params.shortTerms.length > 0) {
    const metaLower = `${block.slug} ${block.title} ${block.one_liner} ${block.tags.join(' ')}`.toLowerCase();
    const contentLower = block.content.slice(0, 8000).toLowerCase();
    for (const term of params.shortTerms) {
      const lower = term.toLowerCase();
      if (metaLower.includes(lower)) score += 1.2;
      else if (contentLower.includes(lower)) score += 0.5;
    }
  }

  if (repoMatched) score += 2.2;
  if (moduleMatched) score += 1.6;
  if (capMatched) score += 0.8;
  score += (3 - block.priority) * 0.35;
  if (block.kind === 'pitfall') score += 0.25;

  return { score: Number(score.toFixed(4)), repoMatched, moduleMatched };
}

function measureIndexCardCost(block: ContextBlockDTO): number {
  return (
    block.slug.length +
    block.title.length +
    block.one_liner.length +
    block.tags.join(',').length
  );
}

function packEntryIntoBudget(
  block: ContextBlockDTO,
  relevanceScore: number,
  remainingBudget: number,
  minPartialBudget = 160,
): { entry: KnowledgePackEntryDTO; used: number } | null {
  const overhead = block.title.length + block.one_liner.length;
  const fullCost = overhead + block.content.length;
  if (fullCost <= remainingBudget) {
    return {
      entry: {
        slug: block.slug,
        title: block.title,
        kind: block.kind,
        category: block.category,
        priority: block.priority,
        one_liner: block.one_liner,
        tags: block.tags,
        applies_to: block.applies_to,
        version: block.version,
        verified_at: block.verified_at,
        content: block.content,
        content_chars: block.content.length,
        truncated: false,
        relevance_score: relevanceScore,
      },
      used: fullCost,
    };
  }

  const suffix = '\n...[truncated]';
  const availForContent = remainingBudget - overhead - suffix.length;
  if (remainingBudget < minPartialBudget || availForContent < 60) {
    return null;
  }

  const clipped = `${block.content.slice(0, availForContent).trimEnd()}${suffix}`;
  return {
    entry: {
      slug: block.slug,
      title: block.title,
      kind: block.kind,
      category: block.category,
      priority: block.priority,
      one_liner: block.one_liner,
      tags: block.tags,
      applies_to: block.applies_to,
      version: block.version,
      verified_at: block.verified_at,
      content: clipped,
      content_chars: clipped.length,
      truncated: true,
      relevance_score: relevanceScore,
    },
    used: overhead + clipped.length,
  };
}

export function buildTaskKnowledgePack(
  db: Db,
  project: ProjectDTO,
  task: TaskDTO | null,
  rawInput: unknown,
  generatedAt: string,
): TaskKnowledgePackDTO {
  const input = GetTaskKnowledgePackSchema.parse(rawInput);
  const maxChars = clampKnowledgePackMaxChars(input.max_chars);

  const l0Allocated = Math.floor(maxChars * 0.2);
  const l1Allocated = Math.floor(maxChars * 0.3);
  const l2BaseAllocated = Math.floor(maxChars * 0.35);
  const l3Allocated = maxChars - l0Allocated - l1Allocated - l2BaseAllocated;

  // Strictly active-only entries from project_contexts (never deprecated, never proposals)
  const activeRows = db
    .prepare(
      `SELECT * FROM project_contexts
       WHERE project_id = ? AND status = 'active'
       ORDER BY priority ASC, updated_at DESC, slug ASC`,
    )
    .all(project.id) as Row[];
  const activeBlocks = activeRows.map(toContextBlockDTO);

  // Merge target repos from input & task
  const repoSet = new Set<string>();
  for (const r of [...(input.target_repos ?? []), ...(task?.target_repos ?? [])]) {
    const clean = r.trim();
    if (clean) repoSet.add(clean);
  }
  const effectiveTargetRepos = Array.from(repoSet);
  const effectiveModules = (input.modules ?? []).map((m) => m.trim()).filter(Boolean);
  const effectiveCapabilities = task?.required_capabilities ?? [];

  const fallbackMode: TaskKnowledgePackDTO['fallback_mode'] =
    effectiveTargetRepos.length > 0 ? 'repo_targeted' : 'global_relevance_fallback';

  // Build EN+CJK bigram query tokens (reusing tokenizeText) + short terms
  const combinedQueryText = [
    task?.title ?? '',
    task?.description ?? '',
    ...(task?.acceptance_criteria ?? []).map((ac) => ac.text),
    input.query ?? '',
    ...effectiveTargetRepos,
    ...effectiveModules,
  ]
    .filter(Boolean)
    .join('\n');
  const queryTokens = tokenizeText(combinedQueryText);
  const shortTerms = parseHybridSearchTokens(
    `${input.query ?? ''} ${task?.title ?? ''}`,
  ).shortTokens;

  // Score all active blocks
  const scoredBlocks = activeBlocks.map((block) => {
    const scored = scoreBlockRelevance(block, {
      queryTokens,
      shortTerms,
      targetRepos: effectiveTargetRepos,
      modules: effectiveModules,
      capabilities: effectiveCapabilities,
    });
    return { block, ...scored };
  });

  const matchedReposSet = new Set<string>();
  for (const item of scoredBlocks) {
    if (item.repoMatched) {
      for (const r of item.block.applies_to.repos) {
        matchedReposSet.add(r);
      }
    }
  }

  const placedSlugs = new Set<string>();
  const truncatedSlugs: string[] = [];

  // --- L0: Redlines (20% budget, merging projects.redlines_json with deduplication) ---
  let l0Used = 0;
  const l0Entries: KnowledgePackEntryDTO[] = [];
  const l0RedlineCandidates = scoredBlocks
    .filter((s) => s.block.kind === 'redline')
    .sort((a, b) => {
      if (a.block.priority !== b.block.priority) return a.block.priority - b.block.priority;
      if (b.score !== a.score) return b.score - a.score;
      return b.block.updated_at.localeCompare(a.block.updated_at);
    });

  // Deduplicate projects.redlines_json against itself and against redline context entries
  const normalizedRedlineCorpus = l0RedlineCandidates.map((c) =>
    normalizeRedlineForDedupe(`${c.block.title} ${c.block.one_liner} ${c.block.content}`),
  );
  const seenProjectRedlines = new Set<string>();
  const uniqueProjectRedlines: string[] = [];
  let deduplicatedProjectRedlinesCount = 0;

  for (const rawLine of project.redlines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const norm = normalizeRedlineForDedupe(trimmed);
    if (!norm) continue;

    if (seenProjectRedlines.has(norm)) {
      deduplicatedProjectRedlinesCount += 1;
      continue;
    }
    const coveredByContext = normalizedRedlineCorpus.some(
      (corpus) => corpus.length > 0 && corpus.includes(norm),
    );
    if (coveredByContext) {
      deduplicatedProjectRedlinesCount += 1;
      seenProjectRedlines.add(norm);
      continue;
    }
    seenProjectRedlines.add(norm);

    if (l0Used + trimmed.length <= l0Allocated) {
      uniqueProjectRedlines.push(trimmed);
      l0Used += trimmed.length;
    } else {
      // Reserve at least clipped redline if L0 has space
      const avail = l0Allocated - l0Used;
      if (avail >= 24) {
        const clipped = deriveOneLiner(trimmed, '', avail);
        uniqueProjectRedlines.push(clipped);
        l0Used += clipped.length;
      }
    }
  }

  for (const cand of l0RedlineCandidates) {
    const remaining = l0Allocated - l0Used;
    if (remaining <= 0) break;
    const packed = packEntryIntoBudget(cand.block, cand.score, remaining, 140);
    if (!packed) continue;
    l0Entries.push(packed.entry);
    l0Used += packed.used;
    placedSlugs.add(cand.block.slug);
    if (packed.entry.truncated) truncatedSlugs.push(cand.block.slug);
  }

  // --- L1: Topology & Repo-Targeted Core Context (30% budget, with empty target_repos fallback) ---
  let l1Used = 0;
  const l1Entries: KnowledgePackEntryDTO[] = [];

  const remainingAfterL0 = scoredBlocks.filter((s) => !placedSlugs.has(s.block.slug));
  const l1Candidates = remainingAfterL0
    .filter((s) => {
      if (s.block.kind === 'topology') return true;
      if (effectiveTargetRepos.length > 0 && s.repoMatched && (s.block.kind === 'decision' || s.block.kind === 'playbook')) {
        return true;
      }
      if (effectiveTargetRepos.length === 0 && s.block.kind === 'decision' && s.block.priority <= 1) {
        return true;
      }
      return false;
    })
    .sort((a, b) => {
      // Prioritize topology, then repo match, then priority, then relevance
      const aTopo = a.block.kind === 'topology' ? 1 : 0;
      const bTopo = b.block.kind === 'topology' ? 1 : 0;
      if (bTopo !== aTopo) return bTopo - aTopo;
      if (a.repoMatched !== b.repoMatched) return a.repoMatched ? -1 : 1;
      if (a.block.priority !== b.block.priority) return a.block.priority - b.block.priority;
      if (b.score !== a.score) return b.score - a.score;
      return b.block.updated_at.localeCompare(a.block.updated_at);
    });

  for (const cand of l1Candidates) {
    const remaining = l1Allocated - l1Used;
    if (remaining <= 0) break;
    const packed = packEntryIntoBudget(cand.block, cand.score, remaining, 180);
    if (!packed) continue;
    l1Entries.push(packed.entry);
    l1Used += packed.used;
    placedSlugs.add(cand.block.slug);
    if (packed.entry.truncated) truncatedSlugs.push(cand.block.slug);
  }

  // --- L2: Task-Relevant Pitfalls / Playbooks / Decisions / Glossaries (35% + rollover from L0 & L1) ---
  const l0Unused = Math.max(0, l0Allocated - l0Used);
  const l1Unused = Math.max(0, l1Allocated - l1Used);
  const l2Rollover = l0Unused + l1Unused;
  const l2EffectiveAllocated = l2BaseAllocated + l2Rollover;
  let l2Used = 0;
  const l2Entries: KnowledgePackEntryDTO[] = [];

  const l2Candidates = scoredBlocks
    .filter((s) => !placedSlugs.has(s.block.slug))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.block.priority !== b.block.priority) return a.block.priority - b.block.priority;
      return b.block.updated_at.localeCompare(a.block.updated_at);
    });

  for (const cand of l2Candidates) {
    const remaining = l2EffectiveAllocated - l2Used;
    if (remaining <= 0) break;
    const packed = packEntryIntoBudget(cand.block, cand.score, remaining, 220);
    if (!packed) continue;
    l2Entries.push(packed.entry);
    l2Used += packed.used;
    placedSlugs.add(cand.block.slug);
    if (packed.entry.truncated) truncatedSlugs.push(cand.block.slug);
  }

  // --- L3: Index Only (15% budget) ---
  let l3Used = 0;
  const l3Index: KnowledgePackIndexCardDTO[] = [];
  const omittedSlugs: string[] = [];

  const l3Candidates = scoredBlocks
    .filter((s) => !placedSlugs.has(s.block.slug))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.block.priority !== b.block.priority) return a.block.priority - b.block.priority;
      return a.block.slug.localeCompare(b.block.slug);
    });

  for (const cand of l3Candidates) {
    const cost = measureIndexCardCost(cand.block);
    if (l3Used + cost <= l3Allocated) {
      l3Index.push({
        slug: cand.block.slug,
        title: cand.block.title,
        kind: cand.block.kind,
        priority: cand.block.priority,
        one_liner: cand.block.one_liner,
        tags: cand.block.tags,
        applies_to: cand.block.applies_to,
        version: cand.block.version,
        content_chars: cand.block.content.length,
      });
      l3Used += cost;
      placedSlugs.add(cand.block.slug);
    } else {
      omittedSlugs.push(cand.block.slug);
    }
  }

  const totalUsed = l0Used + l1Used + l2Used + l3Used;
  const summaryParts: string[] = [
    `Budget ${maxChars} chars (used ${totalUsed}; L0=${l0Used}/${l0Allocated}, L1=${l1Used}/${l1Allocated}, L2=${l2Used}/${l2EffectiveAllocated} [base ${l2BaseAllocated} + rollover ${l2Rollover}], L3=${l3Used}/${l3Allocated}).`,
  ];
  if (truncatedSlugs.length > 0) {
    summaryParts.push(`Truncated ${truncatedSlugs.length} entry(s): [${truncatedSlugs.join(', ')}].`);
  }
  if (omittedSlugs.length > 0) {
    summaryParts.push(
      `Omitted ${omittedSlugs.length} entry(s): [${omittedSlugs.join(', ')}]. Call get_project_context(slugs=[...]) to fetch full content on demand.`,
    );
  }
  if (truncatedSlugs.length === 0 && omittedSlugs.length === 0) {
    summaryParts.push('All active knowledge entries fit within budget.');
  }

  return {
    project_id: project.id,
    task_key: task?.key ?? null,
    max_chars: maxChars,
    total_chars: totalUsed,
    fallback_mode: fallbackMode,
    matched_repos: Array.from(matchedReposSet),
    budget: {
      max_chars: maxChars,
      total_used: totalUsed,
      l0: {
        allocated: l0Allocated,
        used: l0Used,
        item_count: uniqueProjectRedlines.length + l0Entries.length,
      },
      l1: {
        allocated: l1Allocated,
        used: l1Used,
        item_count: l1Entries.length,
      },
      l2: {
        base_allocated: l2BaseAllocated,
        rollover: l2Rollover,
        effective_allocated: l2EffectiveAllocated,
        used: l2Used,
        item_count: l2Entries.length,
      },
      l3: {
        allocated: l3Allocated,
        used: l3Used,
        item_count: l3Index.length,
      },
    },
    l0_redlines: {
      project_redlines: uniqueProjectRedlines,
      deduplicated_project_redlines_count: deduplicatedProjectRedlinesCount,
      entries: l0Entries,
    },
    l1_topology: l1Entries,
    l2_relevant: l2Entries,
    l3_index: l3Index,
    omitted_count: omittedSlugs.length,
    omitted_slugs: omittedSlugs,
    truncated_slugs: truncatedSlugs,
    truncation_summary: summaryParts.join(' '),
    generated_at: generatedAt,
  };
}

// --- Proposal Identity & Ownership Helpers ---

export function isSameProposalOwner(proposalRow: Row, actor: AuthActor): boolean {
  const rowUserId =
    proposalRow.proposed_by_user_id === null || proposalRow.proposed_by_user_id === undefined
      ? null
      : String(proposalRow.proposed_by_user_id);
  const rowTokenId =
    proposalRow.proposed_by_token_id === null || proposalRow.proposed_by_token_id === undefined
      ? null
      : String(proposalRow.proposed_by_token_id);

  if (actor.user_id && rowUserId) {
    return actor.user_id === rowUserId;
  }
  if (actor.token_id && rowTokenId) {
    return actor.token_id === rowTokenId;
  }
  return (
    String(proposalRow.proposed_by_role) === actor.role &&
    String(proposalRow.proposed_by_name) === actor.name
  );
}

// --- Proposal Lifecycle Operations ---

export function proposeKnowledgeEntryInTx(
  db: Db,
  params: {
    projectId: string;
    input: unknown;
    actor: AuthActor;
    now: string;
    assertNoSecretsFn: (payload: unknown, label: string) => void;
    recordEventFn: (event: {
      project_id: string;
      run_id?: string | null;
      actor_role: string;
      actor_name: string;
      actor_user_id?: string | null;
      event_type: string;
      payload: Record<string, unknown>;
      created_at: string;
    }) => void;
  },
): KnowledgeProposalDTO {
  const parsed = ProposeKnowledgeEntrySchema.safeParse(params.input);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid knowledge proposal payload', {
      issues: parsed.error.issues,
    });
  }
  const data = parsed.data;
  params.assertNoSecretsFn(data, 'knowledge proposal');

  return withImmediateTransaction(db, () => {
    const existingCtxRow = db
      .prepare('SELECT * FROM project_contexts WHERE project_id = ? AND slug = ?')
      .get(params.projectId, data.target_slug) as Row | undefined;
    const existingCtx = existingCtxRow ? toContextBlockDTO(existingCtxRow) : null;

    // Validate source_run_id if provided
    if (data.source_run_id) {
      const runRow = db
        .prepare('SELECT id, project_id FROM agent_runs WHERE id = ?')
        .get(data.source_run_id) as { id: string; project_id: string } | undefined;
      if (!runRow || String(runRow.project_id) !== params.projectId) {
        throw new HttpError(
          404,
          'RUN_NOT_FOUND',
          `Agent run "${data.source_run_id}" not found in project "${params.projectId}"`,
        );
      }
    }

    // Resolve fields with inheritance from existing context for update/deprecate
    const rawTitle = data.title ?? existingCtx?.title ?? data.target_slug;
    const rawKind: KnowledgeKind =
      data.kind ??
      (data.category ? categoryToDefaultKind(data.category) : undefined) ??
      existingCtx?.kind ??
      'playbook';
    const rawCategory: ContextCategory =
      data.category ??
      (data.kind ? kindToDefaultCategory(data.kind) : undefined) ??
      existingCtx?.category ??
      kindToDefaultCategory(rawKind);
    const rawPriority =
      data.priority ?? existingCtx?.priority ?? defaultPriorityForKind(rawKind);
    const rawContent =
      data.action === 'deprecate' ? (data.content ?? existingCtx?.content ?? '') : (data.content ?? '');
    const rawSummary =
      data.summary ?? data.one_liner ?? existingCtx?.summary ?? rawTitle;
    const rawOneLiner =
      data.one_liner ??
      (data.summary ? deriveOneLiner(data.summary, rawTitle) : undefined) ??
      existingCtx?.one_liner ??
      deriveOneLiner(rawSummary, rawTitle);
    const rawTags = data.tags ?? existingCtx?.tags ?? [];
    const rawAppliesTo = data.applies_to
      ? normalizeAppliesTo(data.applies_to)
      : (existingCtx?.applies_to ?? { repos: [], modules: [], capabilities: [] });
    const rawSourceTaskKeys = normalizeSourceTaskKeys([
      ...(existingCtx?.source_task_keys ?? []),
      ...(data.source_task_keys ?? []),
    ]);
    const rawSupersededBy =
      data.superseded_by !== undefined ? data.superseded_by : (existingCtx?.superseded_by ?? null);

    // Dual-layer APM-20 redactBody on all text fields
    const titleSan = sanitizeKnowledgeText(rawTitle, { maxLength: 160, truncate: false });
    const oneLinerSan = sanitizeKnowledgeText(rawOneLiner, { maxLength: 140, truncate: false });
    const summarySan = sanitizeKnowledgeText(rawSummary, { maxLength: 500, truncate: false });
    const contentSan = sanitizeKnowledgeText(rawContent, {
      maxLength: KNOWLEDGE_CONTENT_MAX_REDACT_LENGTH,
      truncate: false,
    });
    const rationaleSan = sanitizeKnowledgeText(data.rationale, { maxLength: 2000, truncate: false });
    const redactionReasons = mergeRedactionReasons(
      titleSan.reasons,
      oneLinerSan.reasons,
      summarySan.reasons,
      contentSan.reasons,
      rationaleSan.reasons,
    );

    const finalOneLiner = deriveOneLiner(oneLinerSan.text, titleSan.text);
    const contentSha256 = sha256Text(contentSan.text);

    // Action-specific target & NO_EFFECTIVE_CHANGE validation
    if (data.action === 'create') {
      if (existingCtx && existingCtx.status === 'active') {
        if (sha256Text(existingCtx.content) === contentSha256) {
          throw new HttpError(
            409,
            'NO_EFFECTIVE_CHANGE',
            `Active knowledge entry "${data.target_slug}" already has identical content`,
          );
        }
        throw new HttpError(
          409,
          'SLUG_ALREADY_EXISTS',
          `Active knowledge entry "${data.target_slug}" already exists; use action="update" instead`,
        );
      }
    } else if (data.action === 'update') {
      if (!existingCtx) {
        throw new HttpError(
          404,
          'CONTEXT_NOT_FOUND',
          `Knowledge entry "${data.target_slug}" not found for update proposal`,
        );
      }
      if (existingCtx.status === 'active' && sha256Text(existingCtx.content) === contentSha256) {
        throw new HttpError(
          409,
          'NO_EFFECTIVE_CHANGE',
          `Proposed content for "${data.target_slug}" is identical to the current active entry`,
        );
      }
    } else if (data.action === 'deprecate') {
      if (!existingCtx) {
        throw new HttpError(
          404,
          'CONTEXT_NOT_FOUND',
          `Knowledge entry "${data.target_slug}" not found for deprecate proposal`,
        );
      }
      if (existingCtx.status === 'deprecated') {
        throw new HttpError(
          409,
          'NO_EFFECTIVE_CHANGE',
          `Knowledge entry "${data.target_slug}" is already deprecated`,
        );
      }
    }

    // Dedupe on (project_id, target_slug) pending proposal
    const existingPending = db
      .prepare(
        `SELECT * FROM knowledge_proposals
         WHERE project_id = ? AND target_slug = ? AND status = 'pending'`,
      )
      .get(params.projectId, data.target_slug) as Row | undefined;

    if (existingPending) {
      if (!isSameProposalOwner(existingPending, params.actor)) {
        // Do not leak another worker's proposal contents or identity
        throw new HttpError(
          409,
          'DUPLICATE_PENDING_PROPOSAL',
          `A pending proposal already exists for slug "${data.target_slug}"`,
        );
      }

      // Same proposer: idempotent overwrite in-place
      const proposalId = String(existingPending.id);
      db.prepare(
        `UPDATE knowledge_proposals SET
          action = ?, title = ?, kind = ?, category = ?, priority = ?,
          one_liner = ?, summary = ?, content = ?, content_sha256 = ?,
          tags_json = ?, applies_to_json = ?, source_task_keys_json = ?,
          superseded_by = ?, rationale = ?, source_run_id = ?,
          redaction_reasons_json = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        data.action,
        titleSan.text,
        rawKind,
        rawCategory,
        rawPriority,
        finalOneLiner,
        summarySan.text,
        contentSan.text,
        contentSha256,
        JSON.stringify(rawTags),
        JSON.stringify(rawAppliesTo),
        JSON.stringify(rawSourceTaskKeys),
        rawSupersededBy,
        rationaleSan.text,
        data.source_run_id ?? (existingPending.source_run_id ? String(existingPending.source_run_id) : null),
        JSON.stringify(redactionReasons),
        params.now,
        proposalId,
      );

      params.recordEventFn({
        project_id: params.projectId,
        run_id: data.source_run_id ?? null,
        actor_role: params.actor.role,
        actor_name: params.actor.name,
        actor_user_id: params.actor.user_id,
        event_type: 'knowledge_proposal_updated',
        payload: {
          proposal_id: proposalId,
          target_slug: data.target_slug,
          action: data.action,
          overwritten: true,
        },
        created_at: params.now,
      });

      const saved = db
        .prepare('SELECT * FROM knowledge_proposals WHERE id = ?')
        .get(proposalId) as Row;
      return toKnowledgeProposalDTO(saved, { overwritten: true });
    }

    // Anti-spam quota checks for NEW pending proposals
    const projPendingRow = db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM knowledge_proposals WHERE project_id = ? AND status = 'pending'",
      )
      .get(params.projectId) as { cnt: number } | undefined;
    const projPendingCount = projPendingRow ? Number(projPendingRow.cnt) : 0;
    if (projPendingCount >= MAX_PENDING_PROPOSALS_PER_PROJECT) {
      throw new HttpError(
        409,
        'PROJECT_PROPOSAL_LIMIT_EXCEEDED',
        `Project "${params.projectId}" reached the maximum pending knowledge proposals limit (${MAX_PENDING_PROPOSALS_PER_PROJECT})`,
        { limit: MAX_PENDING_PROPOSALS_PER_PROJECT, current: projPendingCount },
      );
    }

    if (data.source_run_id) {
      const runPropRow = db
        .prepare(
          "SELECT COUNT(*) AS cnt FROM knowledge_proposals WHERE source_run_id = ? AND status != 'withdrawn'",
        )
        .get(data.source_run_id) as { cnt: number } | undefined;
      const runPropCount = runPropRow ? Number(runPropRow.cnt) : 0;
      if (runPropCount >= MAX_PROPOSALS_PER_RUN) {
        throw new HttpError(
          409,
          'RUN_PROPOSAL_LIMIT_EXCEEDED',
          `Run "${data.source_run_id}" reached the maximum knowledge proposals limit (${MAX_PROPOSALS_PER_RUN})`,
          { limit: MAX_PROPOSALS_PER_RUN, current: runPropCount },
        );
      }
    }

    const proposalId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO knowledge_proposals
        (id, project_id, action, target_slug, status, title, kind, category, priority,
         one_liner, summary, content, content_sha256, tags_json, applies_to_json,
         source_task_keys_json, superseded_by, rationale, proposed_by_role,
         proposed_by_name, proposed_by_user_id, proposed_by_token_id, source_run_id,
         redaction_reasons_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      proposalId,
      params.projectId,
      data.action,
      data.target_slug,
      titleSan.text,
      rawKind,
      rawCategory,
      rawPriority,
      finalOneLiner,
      summarySan.text,
      contentSan.text,
      contentSha256,
      JSON.stringify(rawTags),
      JSON.stringify(rawAppliesTo),
      JSON.stringify(rawSourceTaskKeys),
      rawSupersededBy,
      rationaleSan.text,
      params.actor.role,
      params.actor.name,
      params.actor.user_id,
      params.actor.token_id,
      data.source_run_id ?? null,
      JSON.stringify(redactionReasons),
      params.now,
      params.now,
    );

    params.recordEventFn({
      project_id: params.projectId,
      run_id: data.source_run_id ?? null,
      actor_role: params.actor.role,
      actor_name: params.actor.name,
      actor_user_id: params.actor.user_id,
      event_type: 'knowledge_proposal_created',
      payload: {
        proposal_id: proposalId,
        target_slug: data.target_slug,
        action: data.action,
        kind: rawKind,
      },
      created_at: params.now,
    });

    const saved = db
      .prepare('SELECT * FROM knowledge_proposals WHERE id = ?')
      .get(proposalId) as Row;
    return toKnowledgeProposalDTO(saved, { overwritten: false });
  });
}

export function reviewKnowledgeCandidateInTx(
  db: Db,
  params: {
    proposalId: string;
    expectedProjectId?: string;
    input: unknown;
    actor: AuthActor;
    now: string;
    assertProjectAccessFn: (actor: AuthActor, projectId: string) => void;
    assertNoSecretsFn: (payload: unknown, label: string) => void;
    recordEventFn: (event: {
      project_id: string;
      run_id?: string | null;
      actor_role: string;
      actor_name: string;
      actor_user_id?: string | null;
      event_type: string;
      payload: Record<string, unknown>;
      created_at: string;
    }) => void;
  },
): { proposal: KnowledgeProposalDTO; applied_context: ContextBlockDTO | null } {
  const parsed = ReviewKnowledgeCandidateSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid knowledge review payload', {
      issues: parsed.error.issues,
    });
  }
  const data = parsed.data;
  params.assertNoSecretsFn(data, 'knowledge review');

  return withImmediateTransaction(db, () => {
    const proposalRow = db
      .prepare('SELECT * FROM knowledge_proposals WHERE id = ?')
      .get(params.proposalId) as Row | undefined;
    if (!proposalRow) {
      throw new HttpError(404, 'PROPOSAL_NOT_FOUND', `Knowledge proposal "${params.proposalId}" not found`);
    }

    const projectId = String(proposalRow.project_id);
    if (params.expectedProjectId && projectId !== params.expectedProjectId) {
      throw new HttpError(
        404,
        'PROPOSAL_NOT_FOUND',
        `Knowledge proposal "${params.proposalId}" not found in project "${params.expectedProjectId}"`,
      );
    }
    params.assertProjectAccessFn(params.actor, projectId);

    if (String(proposalRow.status) !== 'pending') {
      throw new HttpError(
        409,
        'PROPOSAL_NOT_PENDING',
        `Knowledge proposal "${params.proposalId}" is already "${String(proposalRow.status)}"`,
      );
    }

    const reviewNoteSan = data.review_note
      ? sanitizeKnowledgeText(data.review_note, { maxLength: 2000, truncate: false })
      : null;

    if (data.decision === 'reject') {
      const mergedReasons = mergeRedactionReasons(
        parseJson<string[]>(proposalRow.redaction_reasons_json, []),
        reviewNoteSan?.reasons,
      );
      db.prepare(
        `UPDATE knowledge_proposals SET
          status = 'rejected',
          reviewed_by_role = ?,
          reviewed_by_name = ?,
          reviewed_by_user_id = ?,
          reviewed_at = ?,
          review_note = ?,
          redaction_reasons_json = ?,
          updated_at = ?
         WHERE id = ?`,
      ).run(
        params.actor.role,
        params.actor.name,
        params.actor.user_id,
        params.now,
        reviewNoteSan?.text ?? null,
        JSON.stringify(mergedReasons),
        params.now,
        params.proposalId,
      );

      params.recordEventFn({
        project_id: projectId,
        run_id: proposalRow.source_run_id ? String(proposalRow.source_run_id) : null,
        actor_role: params.actor.role,
        actor_name: params.actor.name,
        actor_user_id: params.actor.user_id,
        event_type: 'knowledge_proposal_rejected',
        payload: {
          proposal_id: params.proposalId,
          target_slug: String(proposalRow.target_slug),
          action: String(proposalRow.action),
        },
        created_at: params.now,
      });

      const updated = db
        .prepare('SELECT * FROM knowledge_proposals WHERE id = ?')
        .get(params.proposalId) as Row;
      return { proposal: toKnowledgeProposalDTO(updated), applied_context: null };
    }

    // decision === 'approve' -> apply atomically to project_contexts, revisions, and FTS5
    const action = String(proposalRow.action) as KnowledgeProposalAction;
    const targetSlug = String(proposalRow.target_slug);

    const existingCtxRow = db
      .prepare('SELECT * FROM project_contexts WHERE project_id = ? AND slug = ?')
      .get(projectId, targetSlug) as Row | undefined;

    const titleSan = sanitizeKnowledgeText(data.title ?? String(proposalRow.title), {
      maxLength: 160,
      truncate: false,
    });
    const finalKind = (data.kind ?? String(proposalRow.kind)) as KnowledgeKind;
    const finalCategory = (data.category ?? String(proposalRow.category)) as ContextCategory;
    const finalPriority = data.priority ?? Number(proposalRow.priority);
    const summarySan = sanitizeKnowledgeText(data.summary ?? String(proposalRow.summary), {
      maxLength: 500,
      truncate: false,
    });
    const oneLinerRaw = data.one_liner ?? String(proposalRow.one_liner);
    const oneLinerSan = sanitizeKnowledgeText(oneLinerRaw, { maxLength: 140, truncate: false });
    const finalOneLiner = deriveOneLiner(oneLinerSan.text, titleSan.text);
    const contentSan = sanitizeKnowledgeText(data.content ?? String(proposalRow.content), {
      maxLength: KNOWLEDGE_CONTENT_MAX_REDACT_LENGTH,
      truncate: false,
    });
    const finalTags = data.tags ?? parseJson<string[]>(proposalRow.tags_json, []);
    const finalAppliesTo = data.applies_to
      ? normalizeAppliesTo(data.applies_to)
      : normalizeAppliesTo(parseJson(proposalRow.applies_to_json, {}));
    const finalSourceTaskKeys = normalizeSourceTaskKeys([
      ...(existingCtxRow ? parseJson<string[]>(existingCtxRow.source_task_keys_json, []) : []),
      ...parseJson<string[]>(proposalRow.source_task_keys_json, []),
      ...(data.source_task_keys ?? []),
    ]);
    const finalSupersededBy =
      data.superseded_by !== undefined
        ? data.superseded_by
        : proposalRow.superseded_by === null || proposalRow.superseded_by === undefined
          ? null
          : String(proposalRow.superseded_by);

    const mergedReasons = mergeRedactionReasons(
      parseJson<string[]>(proposalRow.redaction_reasons_json, []),
      reviewNoteSan?.reasons,
      titleSan.reasons,
      summarySan.reasons,
      oneLinerSan.reasons,
      contentSan.reasons,
    );

    let appliedContextId: string;
    let appliedVersion: number;

    if (action === 'create') {
      if (existingCtxRow && String(existingCtxRow.status) === 'active') {
        throw new HttpError(
          409,
          'SLUG_ALREADY_EXISTS',
          `Cannot approve "create" proposal: active context "${targetSlug}" already exists`,
        );
      }
      if (existingCtxRow) {
        // Reactivate previously deprecated slug
        appliedContextId = String(existingCtxRow.id);
        appliedVersion = Number(existingCtxRow.version ?? 1) + 1;
        db.prepare(
          `UPDATE project_contexts SET
            title = ?, category = ?, summary = ?, content = ?, tags_json = ?,
            kind = ?, status = 'active', priority = ?, applies_to_json = ?,
            one_liner = ?, source_task_keys_json = ?, version = ?,
            superseded_by = NULL, verified_at = ?, updated_at = ?
           WHERE id = ?`,
        ).run(
          titleSan.text,
          finalCategory,
          summarySan.text,
          contentSan.text,
          JSON.stringify(finalTags),
          finalKind,
          finalPriority,
          JSON.stringify(finalAppliesTo),
          finalOneLiner,
          JSON.stringify(finalSourceTaskKeys),
          appliedVersion,
          params.now,
          params.now,
          appliedContextId,
        );
      } else {
        appliedContextId = crypto.randomUUID();
        appliedVersion = 1;
        db.prepare(
          `INSERT INTO project_contexts
            (id, project_id, slug, title, category, summary, content, tags_json,
             kind, status, priority, applies_to_json, one_liner, source_task_keys_json,
             version, superseded_by, verified_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
        ).run(
          appliedContextId,
          projectId,
          targetSlug,
          titleSan.text,
          finalCategory,
          summarySan.text,
          contentSan.text,
          JSON.stringify(finalTags),
          finalKind,
          finalPriority,
          JSON.stringify(finalAppliesTo),
          finalOneLiner,
          JSON.stringify(finalSourceTaskKeys),
          appliedVersion,
          params.now,
          params.now,
          params.now,
        );
      }
    } else if (action === 'update') {
      if (!existingCtxRow) {
        throw new HttpError(
          404,
          'CONTEXT_NOT_FOUND',
          `Cannot approve "update" proposal: context "${targetSlug}" no longer exists`,
        );
      }
      appliedContextId = String(existingCtxRow.id);
      appliedVersion = Number(existingCtxRow.version ?? 1) + 1;
      db.prepare(
        `UPDATE project_contexts SET
          title = ?, category = ?, summary = ?, content = ?, tags_json = ?,
          kind = ?, status = 'active', priority = ?, applies_to_json = ?,
          one_liner = ?, source_task_keys_json = ?, version = ?,
          superseded_by = ?, verified_at = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        titleSan.text,
        finalCategory,
        summarySan.text,
        contentSan.text,
        JSON.stringify(finalTags),
        finalKind,
        finalPriority,
        JSON.stringify(finalAppliesTo),
        finalOneLiner,
        JSON.stringify(finalSourceTaskKeys),
        appliedVersion,
        finalSupersededBy,
        params.now,
        params.now,
        appliedContextId,
      );
    } else {
      // action === 'deprecate'
      if (!existingCtxRow) {
        throw new HttpError(
          404,
          'CONTEXT_NOT_FOUND',
          `Cannot approve "deprecate" proposal: context "${targetSlug}" no longer exists`,
        );
      }
      appliedContextId = String(existingCtxRow.id);
      appliedVersion = Number(existingCtxRow.version ?? 1) + 1;
      db.prepare(
        `UPDATE project_contexts SET
          status = 'deprecated',
          superseded_by = ?,
          source_task_keys_json = ?,
          version = ?,
          verified_at = ?,
          updated_at = ?
         WHERE id = ?`,
      ).run(
        finalSupersededBy,
        JSON.stringify(finalSourceTaskKeys),
        appliedVersion,
        params.now,
        params.now,
        appliedContextId,
      );
    }

    const savedCtxRow = db
      .prepare('SELECT * FROM project_contexts WHERE id = ?')
      .get(appliedContextId) as Row;

    // Atomically write revision and sync FTS5
    insertContextRevisionInTx(db, {
      contextRow: savedCtxRow,
      changeType: action === 'deprecate' ? 'deprecate' : 'proposal_approved',
      changeNote: reviewNoteSan?.text ?? String(proposalRow.rationale ?? ''),
      proposalId: params.proposalId,
      actor: params.actor,
      createdAt: params.now,
    });
    syncContextFtsRowInTx(db, savedCtxRow);

    db.prepare(
      `UPDATE knowledge_proposals SET
        status = 'approved',
        reviewed_by_role = ?,
        reviewed_by_name = ?,
        reviewed_by_user_id = ?,
        reviewed_at = ?,
        review_note = ?,
        applied_context_id = ?,
        applied_version = ?,
        redaction_reasons_json = ?,
        updated_at = ?
       WHERE id = ?`,
    ).run(
      params.actor.role,
      params.actor.name,
      params.actor.user_id,
      params.now,
      reviewNoteSan?.text ?? null,
      appliedContextId,
      appliedVersion,
      JSON.stringify(mergedReasons),
      params.now,
      params.proposalId,
    );

    params.recordEventFn({
      project_id: projectId,
      run_id: proposalRow.source_run_id ? String(proposalRow.source_run_id) : null,
      actor_role: params.actor.role,
      actor_name: params.actor.name,
      actor_user_id: params.actor.user_id,
      event_type: 'knowledge_proposal_approved',
      payload: {
        proposal_id: params.proposalId,
        target_slug: targetSlug,
        action,
        applied_context_id: appliedContextId,
        applied_version: appliedVersion,
      },
      created_at: params.now,
    });

    const updatedProposal = db
      .prepare('SELECT * FROM knowledge_proposals WHERE id = ?')
      .get(params.proposalId) as Row;
    return {
      proposal: toKnowledgeProposalDTO(updatedProposal),
      applied_context: toContextBlockDTO(savedCtxRow),
    };
  });
}

export function listKnowledgeProposalsQuery(
  db: Db,
  projectId: string,
  filters: {
    status?: string;
    target_slug?: string;
    limit?: number;
    offset?: number;
  },
  actor: AuthActor,
): KnowledgeProposalListResponse {
  const statusFilter = (filters.status?.trim() || 'pending').toLowerCase();
  const limit = Math.min(200, Math.max(1, filters.limit ?? 50));
  const offset = Math.max(0, filters.offset ?? 0);

  const whereParts = ['project_id = ?'];
  const params: Array<string | number> = [projectId];

  if (statusFilter !== 'all') {
    whereParts.push('status = ?');
    params.push(statusFilter);
  }
  if (filters.target_slug?.trim()) {
    whereParts.push('target_slug = ?');
    params.push(filters.target_slug.trim());
  }

  const allMatchingRows = db
    .prepare(
      `SELECT * FROM knowledge_proposals
       WHERE ${whereParts.join(' AND ')}
       ORDER BY created_at DESC`,
    )
    .all(...params) as Row[];

  // Worker RBAC isolation: worker can ONLY see their own proposals
  const visibleRows =
    actor.role === 'worker'
      ? allMatchingRows.filter((row) => isSameProposalOwner(row, actor))
      : allMatchingRows;

  const total = visibleRows.length;
  const sliced = visibleRows.slice(offset, offset + limit);

  return {
    proposals: sliced.map((r) => toKnowledgeProposalDTO(r)),
    total,
    limit,
    offset,
  };
}
