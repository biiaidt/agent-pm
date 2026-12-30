import crypto from 'node:crypto';
import {
  BatchIngestConversationMessagesSchema,
  CONVERSATION_DEFAULT_CONTEXT_WINDOW,
  CONVERSATION_MAX_CONTEXT_WINDOW,
  CONVERSATION_MESSAGE_SOURCES,
  CONVERSATION_TOPIC_CATEGORIES,
  CONVERSATION_TOPIC_STATUSES,
  ConvertTopicToTicketSchema,
  GetConversationTopicQuerySchema,
  ListConversationMessagesQuerySchema,
  ListConversationTopicsQuerySchema,
  PromoteTopicToKnowledgeSchema,
  SearchProjectConversationsQuerySchema,
  UpdateConversationTopicStatusSchema,
  UpsertConversationTopicSchema,
  buildKnowledgeSnippet,
  deriveConversationSummaryPreview,
  deriveOneLiner,
  escapeFts5TrigramPhrase,
  escapeLikePattern,
  extractConversationAutoLabels,
  mergeRedactionReasons,
  normalizeConversationAutoLabels,
  normalizeSourceTaskKeys,
  parseHybridSearchTokens,
  redactBody,
  type BatchIngestConversationMessagesResponse,
  type ConversationArchiveStatusDTO,
  type ConversationMessageContextWindowDTO,
  type ConversationMessageDTO,
  type ConversationMessageSnippetDTO,
  type ConversationMessageSource,
  type ConversationTopicCategory,
  type ConversationTopicDetailDTO,
  type ConversationTopicLinkedMessageDTO,
  type ConversationTopicRevisionAction,
  type ConversationTopicRevisionDTO,
  type ConversationTopicStatus,
  type ConversationTopicSummaryDTO,
  type KnowledgeKind,
  type KnowledgeProposalDTO,
  type ListConversationTopicsResponse,
  type RedactionReason,
  type SearchProjectConversationsResponse,
  type TaskDTO,
  type TaskType,
} from '@agent-pm/shared';
import { assertProjectAccess, assertRole, type AuthActor } from './auth.js';
import { parseJson, withImmediateTransaction, type Db } from './db.js';
import { HttpError } from './errors.js';
import { assertNoSecrets, parseOrThrow, type AgentPmService } from './service.js';

type Row = Record<string, unknown>;

const STANDALONE_BEARER_PATTERN = /\b(Bearer)\s+(?!\[redacted\])([A-Za-z0-9._~+/=-]{8,})/gi;
const MAX_CONVERSATION_TEXT_REDACT_LEN = 100_000;

function nowIso(): string {
  return new Date().toISOString();
}

function dedupeTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of tags) {
    const clean = t.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

/**
 * Soft-redaction layer applied AFTER hard 422 `assertNoSecrets`:
 * - Standard APM-20 `redactBody` (sensitive key=value, Authorization: Bearer, host paths, bare SHAs)
 * - Standalone `Bearer <token>` values without an `Authorization:` prefix
 */
export function sanitizeConversationText(
  text: string,
  options: { maxLength?: number; truncate?: boolean } = {},
): { text: string; reasons: RedactionReason[] } {
  const base = redactBody(text, {
    maxLength: options.maxLength ?? MAX_CONVERSATION_TEXT_REDACT_LEN,
    truncate: options.truncate ?? false,
  });
  let current = base.text;
  const reasons = new Set<RedactionReason>(base.redaction_reasons);

  let bearerChanged = false;
  current = current.replace(STANDALONE_BEARER_PATTERN, (_m, scheme: string) => {
    bearerChanged = true;
    return `${scheme} [redacted]`;
  });
  if (bearerChanged) {
    reasons.add('sensitive_kv_redacted');
  }

  return { text: current, reasons: Array.from(reasons) };
}

function sanitizeMetadataValue(
  value: unknown,
  reasonsOut: Set<RedactionReason>,
): unknown {
  if (typeof value === 'string') {
    const res = sanitizeConversationText(value);
    for (const r of res.reasons) reasonsOut.add(r);
    return res.text;
  }
  if (Array.isArray(value)) {
    return value.map((v) => sanitizeMetadataValue(v, reasonsOut));
  }
  if (value !== null && typeof value === 'object') {
    const obj: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      obj[k] = sanitizeMetadataValue(v, reasonsOut);
    }
    return obj;
  }
  return value;
}

function defaultTaskTypeForCategory(category: ConversationTopicCategory): TaskType {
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

function defaultKnowledgeKindForCategory(category: ConversationTopicCategory): KnowledgeKind {
  switch (category) {
    case 'decision':
      return 'decision';
    case 'bug':
      return 'pitfall';
    case 'ops':
      return 'playbook';
    case 'requirement':
      return 'decision';
    case 'question':
    case 'discussion':
      return 'playbook';
  }
}

function deriveKnowledgeSlugFromTopic(topicId: string): string {
  const short = topicId.replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 12) || 'topic';
  return `conv-${short}`;
}

function mergeSummaryIncrementally(existing: string, incoming: string): string {
  const base = existing.trim();
  const next = incoming.trim();
  if (!next) return base;
  if (!base) return next;
  if (base.includes(next)) return base;
  return `${base}\n\n${next}`;
}

export class ConversationsService {
  constructor(
    private readonly db: Db,
    private readonly service: AgentPmService,
  ) {}

  private requireProjectExists(projectId: string): void {
    const row = this.db
      .prepare('SELECT id FROM projects WHERE id = ?')
      .get(projectId) as { id: string } | undefined;
    if (!row) {
      throw new HttpError(404, 'PROJECT_NOT_FOUND', `Project "${projectId}" not found`);
    }
  }

  private resolveMessageRowInProject(projectId: string, idOrExternalId: string): Row {
    const row = this.db
      .prepare(
        `SELECT * FROM conversation_messages
         WHERE project_id = ? AND (id = ? OR external_msg_id = ?)
         LIMIT 1`,
      )
      .get(projectId, idOrExternalId, idOrExternalId) as Row | undefined;
    if (!row) {
      throw new HttpError(
        404,
        'CONVERSATION_MESSAGE_NOT_FOUND',
        `Conversation message "${idOrExternalId}" not found in project "${projectId}"`,
      );
    }
    return row;
  }

  private requireTopicRowInProject(projectId: string, topicId: string): Row {
    const row = this.db
      .prepare(
        `SELECT * FROM conversation_topics
         WHERE id = ? AND project_id = ?`,
      )
      .get(topicId, projectId) as Row | undefined;
    if (!row) {
      throw new HttpError(
        404,
        'CONVERSATION_TOPIC_NOT_FOUND',
        `Conversation topic "${topicId}" not found in project "${projectId}"`,
      );
    }
    return row;
  }

  private getTopicIdsForMessage(messageId: string): string[] {
    const rows = this.db
      .prepare(
        `SELECT topic_id FROM conversation_topic_messages
         WHERE message_id = ?
         ORDER BY created_at ASC`,
      )
      .all(messageId) as Array<{ topic_id: string }>;
    return rows.map((r) => String(r.topic_id));
  }

  private getTopicIdsByMessageIds(messageIds: readonly string[]): Map<string, string[]> {
    const map = new Map<string, string[]>();
    if (messageIds.length === 0) return map;
    const placeholders = messageIds.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `SELECT message_id, topic_id FROM conversation_topic_messages
         WHERE message_id IN (${placeholders})
         ORDER BY created_at ASC`,
      )
      .all(...messageIds) as Array<{ message_id: string; topic_id: string }>;
    for (const r of rows) {
      const mId = String(r.message_id);
      const list = map.get(mId) ?? [];
      list.push(String(r.topic_id));
      map.set(mId, list);
    }
    return map;
  }

  private toMessageDTO(row: Row, topicIds?: string[]): ConversationMessageDTO {
    const id = String(row.id);
    return {
      id,
      project_id: String(row.project_id),
      external_msg_id: String(row.external_msg_id),
      source: String(row.source) as ConversationMessageSource,
      thread_key: String(row.thread_key ?? ''),
      sender: String(row.sender),
      content: String(row.content),
      sent_at: String(row.sent_at),
      auto_labels: normalizeConversationAutoLabels(parseJson(row.auto_labels_json, {})),
      metadata: parseJson<Record<string, unknown>>(row.metadata_json, {}),
      redaction_reasons: mergeRedactionReasons(parseJson<string[]>(row.redaction_reasons_json, [])),
      topic_ids: topicIds ?? this.getTopicIdsForMessage(id),
      created_at: String(row.created_at),
    };
  }

  private getTopicAggregates(
    topicIds: readonly string[],
  ): Map<string, { message_count: number; sources: ConversationMessageSource[]; excerpts: string[] }> {
    const result = new Map<
      string,
      { message_count: number; sources: ConversationMessageSource[]; excerpts: string[] }
    >();
    if (topicIds.length === 0) return result;
    const placeholders = topicIds.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `SELECT l.topic_id, l.excerpt, m.source
         FROM conversation_topic_messages l
         JOIN conversation_messages m ON m.id = l.message_id
         WHERE l.topic_id IN (${placeholders})
         ORDER BY m.sent_at ASC, l.created_at ASC`,
      )
      .all(...topicIds) as Array<{ topic_id: string; excerpt: string; source: string }>;

    for (const r of rows) {
      const tId = String(r.topic_id);
      let entry = result.get(tId);
      if (!entry) {
        entry = { message_count: 0, sources: [], excerpts: [] };
        result.set(tId, entry);
      }
      entry.message_count += 1;
      const src = String(r.source) as ConversationMessageSource;
      if (!entry.sources.includes(src)) {
        entry.sources.push(src);
      }
      if (r.excerpt) {
        entry.excerpts.push(String(r.excerpt));
      }
    }
    return result;
  }

  private toTopicSummaryDTO(
    row: Row,
    agg?: { message_count: number; sources: ConversationMessageSource[]; excerpts: string[] },
    searchMeta?: { tokens?: readonly string[]; matchedFields?: string[]; score?: number },
  ): ConversationTopicSummaryDTO {
    const linkedTaskKeys = normalizeSourceTaskKeys(
      parseJson<string[]>(row.linked_task_keys_json, []),
    );
    const title = String(row.title);
    const summary = String(row.summary ?? '');
    const tags = parseJson<string[]>(row.tags_json, []);
    const excerptsText = (agg?.excerpts ?? []).join(' | ');
    const summaryPreview = deriveConversationSummaryPreview(summary, title, 220);

    let snippet: string | undefined;
    if (searchMeta?.tokens && searchMeta.tokens.length > 0) {
      const snippetBody = excerptsText ? `${summary}\n${excerptsText}` : summary;
      snippet = buildKnowledgeSnippet(snippetBody, summaryPreview, searchMeta.tokens, 220);
    }

    return {
      id: String(row.id),
      project_id: String(row.project_id),
      category: String(row.category) as ConversationTopicCategory,
      title,
      summary_preview: summaryPreview,
      status: String(row.status) as ConversationTopicStatus,
      version: Number(row.version),
      tags,
      linked_task_keys: linkedTaskKeys,
      linked_task_urls: linkedTaskKeys.map((k) => `/tasks/${k}`),
      linked_knowledge_proposal_id:
        row.linked_knowledge_proposal_id === null || row.linked_knowledge_proposal_id === undefined
          ? null
          : String(row.linked_knowledge_proposal_id),
      message_count: agg?.message_count ?? 0,
      sources: agg?.sources ?? [],
      ...(snippet !== undefined ? { snippet } : {}),
      ...(searchMeta?.matchedFields && searchMeta.matchedFields.length > 0
        ? { matched_fields: searchMeta.matchedFields }
        : {}),
      ...(searchMeta?.score !== undefined ? { score: Number(searchMeta.score.toFixed(4)) } : {}),
      created_by_role: String(row.created_by_role),
      created_by_name: String(row.created_by_name),
      updated_by_role: String(row.updated_by_role),
      updated_by_name: String(row.updated_by_name),
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }

  private toRevisionDTO(row: Row): ConversationTopicRevisionDTO {
    return {
      id: String(row.id),
      project_id: String(row.project_id),
      topic_id: String(row.topic_id),
      version: Number(row.version),
      action: String(row.action) as ConversationTopicRevisionAction,
      title: String(row.title),
      category: String(row.category) as ConversationTopicCategory,
      status: String(row.status) as ConversationTopicStatus,
      summary: String(row.summary),
      change_summary: String(row.change_summary ?? ''),
      linked_task_keys: normalizeSourceTaskKeys(
        parseJson<string[]>(row.linked_task_keys_json, []),
      ),
      linked_knowledge_proposal_id:
        row.linked_knowledge_proposal_id === null || row.linked_knowledge_proposal_id === undefined
          ? null
          : String(row.linked_knowledge_proposal_id),
      actor_role: String(row.actor_role),
      actor_name: String(row.actor_name),
      actor_user_id:
        row.actor_user_id === null || row.actor_user_id === undefined
          ? null
          : String(row.actor_user_id),
      created_at: String(row.created_at),
    };
  }

  private syncMessageFtsInTx(row: Row): void {
    const id = String(row.id);
    this.db.prepare('DELETE FROM conversation_messages_fts WHERE message_id = ?').run(id);
    const labels = normalizeConversationAutoLabels(parseJson(row.auto_labels_json, {}));
    const labelsText = [...labels.task_keys, ...labels.categories].join(' ');
    this.db
      .prepare(
        `INSERT INTO conversation_messages_fts
          (message_id, project_id, source, sender, content, labels_text)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        String(row.project_id),
        String(row.source),
        String(row.sender ?? ''),
        String(row.content ?? ''),
        labelsText,
      );
  }

  private syncTopicFtsInTx(topicRow: Row): void {
    const topicId = String(topicRow.id);
    this.db.prepare('DELETE FROM conversation_topics_fts WHERE topic_id = ?').run(topicId);
    const tags = parseJson<string[]>(topicRow.tags_json, []);
    const linkedTaskKeys = normalizeSourceTaskKeys(
      parseJson<string[]>(topicRow.linked_task_keys_json, []),
    );
    const linkRows = this.db
      .prepare(
        `SELECT excerpt FROM conversation_topic_messages
         WHERE topic_id = ?
         ORDER BY created_at ASC`,
      )
      .all(topicId) as Array<{ excerpt: string }>;
    const excerptsText = linkRows.map((r) => String(r.excerpt ?? '')).join('\n');
    const tagsText = [...tags, ...linkedTaskKeys].join(' ');

    this.db
      .prepare(
        `INSERT INTO conversation_topics_fts
          (topic_id, project_id, category, title, summary, tags_text, excerpts_text)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        topicId,
        String(topicRow.project_id),
        String(topicRow.category),
        String(topicRow.title ?? ''),
        String(topicRow.summary ?? ''),
        tagsText,
        excerptsText,
      );
  }

  private insertRevisionInTx(params: {
    topicRow: Row;
    action: ConversationTopicRevisionAction;
    changeSummary: string;
    actor: AuthActor;
    createdAt: string;
  }): void {
    const r = params.topicRow;
    this.db
      .prepare(
        `INSERT INTO conversation_topic_revisions
          (id, project_id, topic_id, version, action, title, category, status, summary,
           change_summary, linked_task_keys_json, linked_knowledge_proposal_id,
           actor_role, actor_name, actor_user_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        crypto.randomUUID(),
        String(r.project_id),
        String(r.id),
        Number(r.version),
        params.action,
        String(r.title),
        String(r.category),
        String(r.status),
        String(r.summary),
        params.changeSummary,
        String(r.linked_task_keys_json ?? '[]'),
        r.linked_knowledge_proposal_id === null || r.linked_knowledge_proposal_id === undefined
          ? null
          : String(r.linked_knowledge_proposal_id),
        params.actor.role,
        params.actor.name,
        params.actor.user_id,
        params.createdAt,
      );
  }

  // --- AC-2.1: Idempotent Batch Message Append + 0-Token Auto-Labeling ---

  ingestMessages(
    projectId: string,
    input: unknown,
    actor: AuthActor,
  ): BatchIngestConversationMessagesResponse {
    assertRole(
      actor,
      ['admin', 'orchestrator', 'worker'],
      'Members are read-only and cannot ingest conversation messages',
    );
    assertProjectAccess(actor, projectId);
    this.requireProjectExists(projectId);

    const data = parseOrThrow(BatchIngestConversationMessagesSchema, input);
    // Hard 422 gate across the entire batch before touching SQLite
    assertNoSecrets(data, 'conversation messages');

    const now = nowIso();
    const insertedRows: Row[] = [];
    const skippedExternalIds: string[] = [];

    withImmediateTransaction(this.db, () => {
      const checkStmt = this.db.prepare(
        `SELECT id FROM conversation_messages
         WHERE project_id = ? AND external_msg_id = ?`,
      );
      const insertStmt = this.db.prepare(
        `INSERT INTO conversation_messages
          (id, project_id, external_msg_id, source, thread_key, sender, content, sent_at,
           auto_labels_json, metadata_json, redaction_reasons_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      const seenInBatch = new Set<string>();
      for (const msg of data.messages) {
        if (seenInBatch.has(msg.external_msg_id)) {
          skippedExternalIds.push(msg.external_msg_id);
          continue;
        }
        seenInBatch.add(msg.external_msg_id);

        const exists = checkStmt.get(projectId, msg.external_msg_id) as { id: string } | undefined;
        if (exists) {
          skippedExternalIds.push(msg.external_msg_id);
          continue;
        }

        const reasonsSet = new Set<RedactionReason>();
        const cleanSender = sanitizeConversationText(msg.sender, { maxLength: 160 });
        for (const r of cleanSender.reasons) reasonsSet.add(r);
        const cleanContent = sanitizeConversationText(msg.content);
        for (const r of cleanContent.reasons) reasonsSet.add(r);
        const cleanMetadata = msg.metadata
          ? (sanitizeMetadataValue(msg.metadata, reasonsSet) as Record<string, unknown>)
          : {};

        const autoLabels = extractConversationAutoLabels(cleanContent.text);
        const id = crypto.randomUUID();
        const sentAt = msg.sent_at ?? now;
        const threadKey = msg.thread_key ?? '';
        const redactionReasons = Array.from(reasonsSet);

        insertStmt.run(
          id,
          projectId,
          msg.external_msg_id,
          msg.source,
          threadKey,
          cleanSender.text,
          cleanContent.text,
          sentAt,
          JSON.stringify(autoLabels),
          JSON.stringify(cleanMetadata),
          JSON.stringify(redactionReasons),
          now,
        );

        const insertedRow: Row = {
          id,
          project_id: projectId,
          external_msg_id: msg.external_msg_id,
          source: msg.source,
          thread_key: threadKey,
          sender: cleanSender.text,
          content: cleanContent.text,
          sent_at: sentAt,
          auto_labels_json: JSON.stringify(autoLabels),
          metadata_json: JSON.stringify(cleanMetadata),
          redaction_reasons_json: JSON.stringify(redactionReasons),
          created_at: now,
        };
        this.syncMessageFtsInTx(insertedRow);
        insertedRows.push(insertedRow);
      }
    });

    return {
      project_id: projectId,
      inserted_count: insertedRows.length,
      skipped_count: skippedExternalIds.length,
      messages: insertedRows.map((row) => this.toMessageDTO(row, [])),
      skipped_external_ids: skippedExternalIds,
    };
  }

  // --- List Messages & Context Window ---

  listMessages(
    projectId: string,
    rawQuery: unknown,
    actor: AuthActor,
  ): {
    project_id: string;
    messages: ConversationMessageDTO[];
    total: number;
    limit: number;
    offset: number;
  } {
    assertRole(actor, ['admin', 'orchestrator', 'worker', 'member']);
    assertProjectAccess(actor, projectId);
    this.requireProjectExists(projectId);

    const q = parseOrThrow(ListConversationMessagesQuerySchema, rawQuery ?? {});
    const limit = q.limit ?? 50;
    const offset = q.offset ?? 0;

    const whereParts = ['m.project_id = ?'];
    const params: Array<string | number> = [projectId];

    if (q.source) {
      whereParts.push('m.source = ?');
      params.push(q.source);
    }
    if (q.thread_key !== undefined) {
      whereParts.push('m.thread_key = ?');
      params.push(q.thread_key);
    }
    if (q.since) {
      whereParts.push('m.sent_at >= ?');
      params.push(q.since);
    }
    if (q.until) {
      whereParts.push('m.sent_at <= ?');
      params.push(q.until);
    }
    if (q.unlinked_only) {
      whereParts.push(
        'NOT EXISTS (SELECT 1 FROM conversation_topic_messages l WHERE l.message_id = m.id)',
      );
    }

    const whereSql = whereParts.join(' AND ');
    const totalRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM conversation_messages m WHERE ${whereSql}`)
      .get(...params) as { cnt: number };

    const rows = this.db
      .prepare(
        `SELECT m.* FROM conversation_messages m
         WHERE ${whereSql}
         ORDER BY m.sent_at DESC, m.created_at DESC, m.id DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as Row[];

    const topicIdsMap = this.getTopicIdsByMessageIds(rows.map((r) => String(r.id)));
    return {
      project_id: projectId,
      messages: rows.map((r) => this.toMessageDTO(r, topicIdsMap.get(String(r.id)) ?? [])),
      total: Number(totalRow.cnt),
      limit,
      offset,
    };
  }

  getMessageContextWindow(
    projectId: string,
    messageIdOrExternalId: string,
    rawWindow: number | undefined,
    actor: AuthActor,
  ): ConversationMessageContextWindowDTO {
    assertRole(actor, ['admin', 'orchestrator', 'worker', 'member']);
    assertProjectAccess(actor, projectId);
    this.requireProjectExists(projectId);

    const window = Math.min(
      CONVERSATION_MAX_CONTEXT_WINDOW,
      Math.max(0, Math.floor(rawWindow ?? CONVERSATION_DEFAULT_CONTEXT_WINDOW)),
    );
    const targetRow = this.resolveMessageRowInProject(projectId, messageIdOrExternalId);
    const targetId = String(targetRow.id);
    const source = String(targetRow.source) as ConversationMessageSource;
    const threadKey = String(targetRow.thread_key ?? '');
    const sentAt = String(targetRow.sent_at);
    const createdAt = String(targetRow.created_at);

    const beforeRows =
      window > 0
        ? ((this.db
            .prepare(
              `SELECT * FROM conversation_messages
               WHERE project_id = ? AND source = ? AND thread_key = ?
                 AND (sent_at < ? OR (sent_at = ? AND (created_at < ? OR (created_at = ? AND id < ?))))
               ORDER BY sent_at DESC, created_at DESC, id DESC
               LIMIT ?`,
            )
            .all(
              projectId,
              source,
              threadKey,
              sentAt,
              sentAt,
              createdAt,
              createdAt,
              targetId,
              window,
            ) as Row[]).reverse())
        : [];

    const afterRows =
      window > 0
        ? (this.db
            .prepare(
              `SELECT * FROM conversation_messages
               WHERE project_id = ? AND source = ? AND thread_key = ?
                 AND (sent_at > ? OR (sent_at = ? AND (created_at > ? OR (created_at = ? AND id > ?))))
               ORDER BY sent_at ASC, created_at ASC, id ASC
               LIMIT ?`,
            )
            .all(
              projectId,
              source,
              threadKey,
              sentAt,
              sentAt,
              createdAt,
              createdAt,
              targetId,
              window,
            ) as Row[])
        : [];

    const allIds = [...beforeRows, targetRow, ...afterRows].map((r) => String(r.id));
    const topicIdsMap = this.getTopicIdsByMessageIds(allIds);

    return {
      target_message_id: targetId,
      external_msg_id: String(targetRow.external_msg_id),
      source,
      thread_key: threadKey,
      window,
      before: beforeRows.map((r) => this.toMessageDTO(r, topicIdsMap.get(String(r.id)) ?? [])),
      target: this.toMessageDTO(targetRow, topicIdsMap.get(targetId) ?? []),
      after: afterRows.map((r) => this.toMessageDTO(r, topicIdsMap.get(String(r.id)) ?? [])),
    };
  }

  // --- Archive Status (for CLI `status` and observability) ---

  getArchiveStatus(projectId: string, actor: AuthActor): ConversationArchiveStatusDTO {
    assertRole(actor, ['admin', 'orchestrator', 'worker', 'member']);
    assertProjectAccess(actor, projectId);
    this.requireProjectExists(projectId);

    const msgCounts = this.db
      .prepare(
        `SELECT source, COUNT(*) AS cnt
         FROM conversation_messages
         WHERE project_id = ?
         GROUP BY source`,
      )
      .all(projectId) as Array<{ source: string; cnt: number }>;

    const messagesBySource: Record<ConversationMessageSource, number> = {
      group: 0,
      home: 0,
      manual: 0,
    };
    let totalMessages = 0;
    for (const r of msgCounts) {
      const s = String(r.source) as ConversationMessageSource;
      if (CONVERSATION_MESSAGE_SOURCES.includes(s)) {
        messagesBySource[s] = Number(r.cnt);
      }
      totalMessages += Number(r.cnt);
    }

    const unlinkedRow = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM conversation_messages m
         WHERE m.project_id = ?
           AND NOT EXISTS (SELECT 1 FROM conversation_topic_messages l WHERE l.message_id = m.id)`,
      )
      .get(projectId) as { cnt: number };

    const latestMsg = this.db
      .prepare(
        `SELECT sent_at, external_msg_id
         FROM conversation_messages
         WHERE project_id = ?
         ORDER BY sent_at DESC, created_at DESC, id DESC
         LIMIT 1`,
      )
      .get(projectId) as { sent_at: string; external_msg_id: string } | undefined;

    const statusRows = this.db
      .prepare(
        `SELECT status, COUNT(*) AS cnt
         FROM conversation_topics
         WHERE project_id = ?
         GROUP BY status`,
      )
      .all(projectId) as Array<{ status: string; cnt: number }>;

    const topicsByStatus: Record<ConversationTopicStatus, number> = {
      open: 0,
      ticketed: 0,
      resolved: 0,
      parked: 0,
    };
    let totalTopics = 0;
    for (const r of statusRows) {
      const st = String(r.status) as ConversationTopicStatus;
      if (CONVERSATION_TOPIC_STATUSES.includes(st)) {
        topicsByStatus[st] = Number(r.cnt);
      }
      totalTopics += Number(r.cnt);
    }

    const catRows = this.db
      .prepare(
        `SELECT category, COUNT(*) AS cnt
         FROM conversation_topics
         WHERE project_id = ?
         GROUP BY category`,
      )
      .all(projectId) as Array<{ category: string; cnt: number }>;

    const topicsByCategory: Record<ConversationTopicCategory, number> = {
      requirement: 0,
      bug: 0,
      decision: 0,
      question: 0,
      ops: 0,
      discussion: 0,
    };
    for (const r of catRows) {
      const cat = String(r.category) as ConversationTopicCategory;
      if (CONVERSATION_TOPIC_CATEGORIES.includes(cat)) {
        topicsByCategory[cat] = Number(r.cnt);
      }
    }

    return {
      project_id: projectId,
      total_messages: totalMessages,
      unlinked_messages: Number(unlinkedRow.cnt),
      messages_by_source: messagesBySource,
      total_topics: totalTopics,
      topics_by_status: topicsByStatus,
      topics_by_category: topicsByCategory,
      latest_message_sent_at: latestMsg ? String(latestMsg.sent_at) : null,
      latest_external_msg_id: latestMsg ? String(latestMsg.external_msg_id) : null,
    };
  }

  // --- AC-2.2: Hybrid FTS5 Trigram + Chinese Short-Word Search (Two-Hop Hop 1) ---

  searchConversations(
    projectId: string,
    rawQuery: unknown,
    actor: AuthActor,
  ): SearchProjectConversationsResponse {
    assertRole(actor, ['admin', 'orchestrator', 'worker', 'member']);
    assertProjectAccess(actor, projectId);
    this.requireProjectExists(projectId);

    const q = parseOrThrow(SearchProjectConversationsQuerySchema, rawQuery ?? {});
    const queryText = q.query?.trim() ?? '';
    const tokens = parseHybridSearchTokens(queryText);
    const limit = q.limit ?? 30;
    const offset = q.offset ?? 0;

    type ScoredTopic = {
      row: Row;
      score: number;
      matchedFields: Set<string>;
    };
    const topicMap = new Map<string, ScoredTopic>();

    const buildTopicShortLike = (shortTokens: readonly string[]) => {
      const clauses: string[] = [];
      const params: string[] = [];
      for (const tok of shortTokens) {
        const pat = `%${escapeLikePattern(tok)}%`;
        clauses.push(
          `(LOWER(t.title) LIKE LOWER(?) ESCAPE '\\'
            OR LOWER(t.summary) LIKE LOWER(?) ESCAPE '\\'
            OR LOWER(t.tags_json) LIKE LOWER(?) ESCAPE '\\'
            OR LOWER(t.linked_task_keys_json) LIKE LOWER(?) ESCAPE '\\'
            OR EXISTS (
              SELECT 1 FROM conversation_topic_messages l
              WHERE l.topic_id = t.id AND LOWER(l.excerpt) LIKE LOWER(?) ESCAPE '\\'
            ))`,
        );
        params.push(pat, pat, pat, pat, pat);
      }
      return { clauses, params };
    };

    const buildMsgShortLike = (shortTokens: readonly string[]) => {
      const clauses: string[] = [];
      const params: string[] = [];
      for (const tok of shortTokens) {
        const pat = `%${escapeLikePattern(tok)}%`;
        clauses.push(
          `(LOWER(m.content) LIKE LOWER(?) ESCAPE '\\'
            OR LOWER(m.sender) LIKE LOWER(?) ESCAPE '\\'
            OR LOWER(m.auto_labels_json) LIKE LOWER(?) ESCAPE '\\')`,
        );
        params.push(pat, pat, pat);
      }
      return { clauses, params };
    };

    const addTopicCandidate = (row: Row, score: number, field?: string) => {
      const id = String(row.id);
      const existing = topicMap.get(id);
      if (existing) {
        existing.score = Math.max(existing.score, score) + 0.5;
        if (field) existing.matchedFields.add(field);
      } else {
        const matchedFields = new Set<string>();
        if (field) matchedFields.add(field);
        topicMap.set(id, { row, score, matchedFields });
      }
    };

    // 1. Search Topics
    if (tokens.allTokens.length === 0) {
      const rows = this.db
        .prepare(
          `SELECT t.* FROM conversation_topics t
           WHERE t.project_id = ?
           ORDER BY t.updated_at DESC`,
        )
        .all(projectId) as Row[];
      for (const r of rows) {
        addTopicCandidate(r, 0);
      }
    } else if (tokens.ftsTokens.length > 0) {
      const ftsExpr = tokens.ftsTokens.map(escapeFts5TrigramPhrase).join(' ');
      const shortLike = buildTopicShortLike(tokens.shortTokens);
      const whereParts = [
        'f.project_id = ?',
        't.project_id = ?',
        'conversation_topics_fts MATCH ?',
        ...shortLike.clauses,
      ];
      const rows = this.db
        .prepare(
          `SELECT t.*, bm25(conversation_topics_fts, 0.0, 0.0, 0.0, 6.0, 3.0, 4.0, 2.0) AS fts_bm25
           FROM conversation_topics_fts f
           JOIN conversation_topics t ON t.id = f.topic_id
           WHERE ${whereParts.join(' AND ')}
           ORDER BY fts_bm25 ASC, t.updated_at DESC`,
        )
        .all(projectId, projectId, ftsExpr, ...shortLike.params) as Row[];

      for (const r of rows) {
        const bm25Raw = Number(r.fts_bm25 ?? 0);
        const score = Math.abs(Number.isFinite(bm25Raw) ? bm25Raw : 0) * 10 + 1;
        addTopicCandidate(r, score, 'topic');
      }
    } else {
      // Pure 1-2 code-point short terms (e.g., "黑框", "权限", "UI")
      const shortLike = buildTopicShortLike(tokens.shortTokens);
      const rows = this.db
        .prepare(
          `SELECT t.* FROM conversation_topics t
           WHERE t.project_id = ? AND ${shortLike.clauses.join(' AND ')}
           ORDER BY t.updated_at DESC`,
        )
        .all(projectId, ...shortLike.params) as Row[];
      for (const r of rows) {
        addTopicCandidate(r, 5, 'topic_short');
      }
    }

    // 2. Search Messages (bounded snippets only; also surface topics linked to matched messages)
    type ScoredMessage = { row: Row; score: number };
    const matchedMessages: ScoredMessage[] = [];

    if (tokens.allTokens.length > 0) {
      if (tokens.ftsTokens.length > 0) {
        const ftsExpr = tokens.ftsTokens.map(escapeFts5TrigramPhrase).join(' ');
        const shortLike = buildMsgShortLike(tokens.shortTokens);
        const whereParts = [
          'f.project_id = ?',
          'm.project_id = ?',
          'conversation_messages_fts MATCH ?',
          ...shortLike.clauses,
        ];
        const params: Array<string | number> = [projectId, projectId, ftsExpr, ...shortLike.params];
        if (q.source) {
          whereParts.push('m.source = ?');
          params.push(q.source);
        }
        if (q.since) {
          whereParts.push('m.sent_at >= ?');
          params.push(q.since);
        }
        if (q.until) {
          whereParts.push('m.sent_at <= ?');
          params.push(q.until);
        }
        const msgRows = this.db
          .prepare(
            `SELECT m.*, bm25(conversation_messages_fts, 0.0, 0.0, 0.0, 2.0, 4.0, 5.0) AS fts_bm25
             FROM conversation_messages_fts f
             JOIN conversation_messages m ON m.id = f.message_id
             WHERE ${whereParts.join(' AND ')}
             ORDER BY fts_bm25 ASC, m.sent_at DESC
             LIMIT 200`,
          )
          .all(...params) as Row[];
        for (const r of msgRows) {
          const bm25Raw = Number(r.fts_bm25 ?? 0);
          matchedMessages.push({
            row: r,
            score: Math.abs(Number.isFinite(bm25Raw) ? bm25Raw : 0) * 10 + 1,
          });
        }
      } else {
        const shortLike = buildMsgShortLike(tokens.shortTokens);
        const whereParts = ['m.project_id = ?', ...shortLike.clauses];
        const params: Array<string | number> = [projectId, ...shortLike.params];
        if (q.source) {
          whereParts.push('m.source = ?');
          params.push(q.source);
        }
        if (q.since) {
          whereParts.push('m.sent_at >= ?');
          params.push(q.since);
        }
        if (q.until) {
          whereParts.push('m.sent_at <= ?');
          params.push(q.until);
        }
        const msgRows = this.db
          .prepare(
            `SELECT m.* FROM conversation_messages m
             WHERE ${whereParts.join(' AND ')}
             ORDER BY m.sent_at DESC
             LIMIT 200`,
          )
          .all(...params) as Row[];
        for (const r of msgRows) {
          matchedMessages.push({ row: r, score: 4 });
        }
      }
    }

    // Resolve topic_ids for matched message snippets without polluting unrelated N:M sibling topics
    const msgIds = matchedMessages.map((m) => String(m.row.id));
    const msgTopicMap = this.getTopicIdsByMessageIds(msgIds);

    // Compute aggregates & evaluate field hits + structured filters on topics
    const allTopicIds = Array.from(topicMap.keys());
    const aggMap = this.getTopicAggregates(allTopicIds);

    let topicItems = Array.from(topicMap.values()).filter((item) => {
      const r = item.row;
      if (q.category && String(r.category) !== q.category) return false;
      if (q.status && String(r.status) !== q.status) return false;
      if (q.since && String(r.updated_at) < q.since) return false;
      if (q.until && String(r.updated_at) > q.until) return false;
      if (q.source) {
        const agg = aggMap.get(String(r.id));
        if (!agg || !agg.sources.includes(q.source)) return false;
      }
      return true;
    });

    // Enrich field match scores for precise ranking
    if (tokens.allTokens.length > 0) {
      for (const item of topicItems) {
        const r = item.row;
        const agg = aggMap.get(String(r.id));
        const titleLow = String(r.title ?? '').toLowerCase();
        const summaryLow = String(r.summary ?? '').toLowerCase();
        const tagsLow = parseJson<string[]>(r.tags_json, []).join(' ').toLowerCase();
        const keysLow = parseJson<string[]>(r.linked_task_keys_json, []).join(' ').toLowerCase();
        const excerptsLow = (agg?.excerpts ?? []).join(' ').toLowerCase();

        for (const tok of tokens.allTokens) {
          const tLow = tok.toLowerCase();
          if (titleLow.includes(tLow)) {
            item.matchedFields.add('title');
            item.score += 6;
          }
          if (keysLow.includes(tLow)) {
            item.matchedFields.add('linked_task_keys');
            item.score += 5;
          }
          if (tagsLow.includes(tLow)) {
            item.matchedFields.add('tags');
            item.score += 4;
          }
          if (summaryLow.includes(tLow)) {
            item.matchedFields.add('summary');
            item.score += 3;
          }
          if (excerptsLow.includes(tLow)) {
            item.matchedFields.add('excerpts');
            item.score += 2;
          }
        }
      }
    }

    topicItems.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return String(b.row.updated_at).localeCompare(String(a.row.updated_at));
    });

    const totalTopics = topicItems.length;
    const pagedTopics = topicItems.slice(offset, offset + limit).map((item) => {
      const agg = aggMap.get(String(item.row.id));
      const cleanFields = Array.from(item.matchedFields).filter(
        (f) => f !== 'topic' && f !== 'topic_short',
      );
      return this.toTopicSummaryDTO(item.row, agg, {
        tokens: tokens.allTokens,
        matchedFields: cleanFields,
        score: tokens.allTokens.length > 0 ? item.score : undefined,
      });
    });

    // Build compact message snippets (NEVER returning full message content)
    const totalMessageHits = matchedMessages.length;
    const messageHits: ConversationMessageSnippetDTO[] = matchedMessages
      .slice(0, Math.min(limit, 50))
      .map((m) => {
        const r = m.row;
        const content = String(r.content ?? '');
        return {
          id: String(r.id),
          project_id: String(r.project_id),
          external_msg_id: String(r.external_msg_id),
          source: String(r.source) as ConversationMessageSource,
          thread_key: String(r.thread_key ?? ''),
          sender: String(r.sender),
          sent_at: String(r.sent_at),
          snippet: buildKnowledgeSnippet(content, deriveOneLiner(content, '', 140), tokens.allTokens, 220),
          auto_labels: normalizeConversationAutoLabels(parseJson(r.auto_labels_json, {})),
          topic_ids: msgTopicMap.get(String(r.id)) ?? [],
          score: Number(m.score.toFixed(4)),
        };
      });

    return {
      project_id: projectId,
      query: queryText,
      topics: pagedTopics,
      message_hits: messageHits,
      total_topics: totalTopics,
      total_message_hits: totalMessageHits,
    };
  }

  // --- AC-2.3: List Topics (Summary without raw message content) ---

  listTopics(
    projectId: string,
    rawQuery: unknown,
    actor: AuthActor,
  ): ListConversationTopicsResponse {
    assertRole(actor, ['admin', 'orchestrator', 'worker', 'member']);
    assertProjectAccess(actor, projectId);
    this.requireProjectExists(projectId);

    const q = parseOrThrow(ListConversationTopicsQuerySchema, rawQuery ?? {});
    const limit = q.limit ?? 50;
    const offset = q.offset ?? 0;

    if (q.query && q.query.trim()) {
      const searchRes = this.searchConversations(
        projectId,
        {
          query: q.query,
          category: q.category,
          status: q.status,
          source: q.source,
          limit,
          offset,
        },
        actor,
      );
      return {
        project_id: projectId,
        topics: searchRes.topics,
        total: searchRes.total_topics,
        limit,
        offset,
      };
    }

    const whereParts = ['t.project_id = ?'];
    const params: Array<string | number> = [projectId];
    if (q.category) {
      whereParts.push('t.category = ?');
      params.push(q.category);
    }
    if (q.status) {
      whereParts.push('t.status = ?');
      params.push(q.status);
    }
    if (q.source) {
      whereParts.push(
        `EXISTS (
          SELECT 1 FROM conversation_topic_messages l
          JOIN conversation_messages m ON m.id = l.message_id
          WHERE l.topic_id = t.id AND m.source = ?
        )`,
      );
      params.push(q.source);
    }

    const whereSql = whereParts.join(' AND ');
    const totalRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM conversation_topics t WHERE ${whereSql}`)
      .get(...params) as { cnt: number };

    const rows = this.db
      .prepare(
        `SELECT t.* FROM conversation_topics t
         WHERE ${whereSql}
         ORDER BY t.updated_at DESC, t.created_at DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as Row[];

    const aggMap = this.getTopicAggregates(rows.map((r) => String(r.id)));
    return {
      project_id: projectId,
      topics: rows.map((r) => this.toTopicSummaryDTO(r, aggMap.get(String(r.id)))),
      total: Number(totalRow.cnt),
      limit,
      offset,
    };
  }

  // --- AC-2.4: Topic Detail (Two-Hop Hop 2: Excerpts, Linked Messages, Revisions, Context Window) ---

  getTopicDetail(
    projectId: string,
    topicId: string,
    rawQuery: unknown,
    actor: AuthActor,
  ): ConversationTopicDetailDTO {
    assertRole(actor, ['admin', 'orchestrator', 'worker', 'member']);
    assertProjectAccess(actor, projectId);
    this.requireProjectExists(projectId);

    const q = parseOrThrow(GetConversationTopicQuerySchema, rawQuery ?? {});
    const topicRow = this.requireTopicRowInProject(projectId, topicId);

    const includeMessages = q.include_messages !== false;
    const includeRevisions = q.include_revisions !== false;

    const aggMap = this.getTopicAggregates([topicId]);
    const summaryDto = this.toTopicSummaryDTO(topicRow, aggMap.get(topicId));

    const messages: ConversationTopicLinkedMessageDTO[] = includeMessages
      ? (
          this.db
            .prepare(
              `SELECT
                 l.id AS link_id,
                 l.excerpt AS excerpt,
                 l.start_offset AS start_offset,
                 l.end_offset AS end_offset,
                 l.created_at AS linked_at,
                 m.id AS message_id,
                 m.external_msg_id AS external_msg_id,
                 m.source AS source,
                 m.thread_key AS thread_key,
                 m.sender AS sender,
                 m.sent_at AS sent_at,
                 m.content AS content,
                 m.auto_labels_json AS auto_labels_json,
                 m.redaction_reasons_json AS redaction_reasons_json
               FROM conversation_topic_messages l
               JOIN conversation_messages m ON m.id = l.message_id
               WHERE l.topic_id = ? AND l.project_id = ? AND m.project_id = ?
               ORDER BY m.sent_at ASC, l.created_at ASC`,
            )
            .all(topicId, projectId, projectId) as Row[]
        ).map((r) => ({
          link_id: String(r.link_id),
          message_id: String(r.message_id),
          external_msg_id: String(r.external_msg_id),
          source: String(r.source) as ConversationMessageSource,
          thread_key: String(r.thread_key ?? ''),
          sender: String(r.sender),
          sent_at: String(r.sent_at),
          excerpt: String(r.excerpt),
          start_offset:
            r.start_offset === null || r.start_offset === undefined ? null : Number(r.start_offset),
          end_offset:
            r.end_offset === null || r.end_offset === undefined ? null : Number(r.end_offset),
          content: String(r.content),
          auto_labels: normalizeConversationAutoLabels(parseJson(r.auto_labels_json, {})),
          redaction_reasons: mergeRedactionReasons(
            parseJson<string[]>(r.redaction_reasons_json, []),
          ),
          linked_at: String(r.linked_at),
        }))
      : [];

    const revisions: ConversationTopicRevisionDTO[] = includeRevisions
      ? (
          this.db
            .prepare(
              `SELECT * FROM conversation_topic_revisions
               WHERE topic_id = ? AND project_id = ?
               ORDER BY version DESC`,
            )
            .all(topicId, projectId) as Row[]
        ).map((r) => this.toRevisionDTO(r))
      : [];

    let contextWindow: ConversationMessageContextWindowDTO | null | undefined;
    if (q.context_message_id) {
      contextWindow = this.getMessageContextWindow(
        projectId,
        q.context_message_id,
        q.context_window,
        actor,
      );
    }

    return {
      ...summaryDto,
      summary: String(topicRow.summary),
      redaction_reasons: mergeRedactionReasons(
        parseJson<string[]>(topicRow.redaction_reasons_json, []),
      ),
      messages,
      revisions,
      ...(contextWindow !== undefined ? { context_window: contextWindow } : {}),
    };
  }

  // --- AC-2.5: Create / Incremental Append / Merge Topic with N:M Message Excerpt Links ---

  upsertTopic(
    projectId: string,
    input: unknown,
    actor: AuthActor,
  ): { created: boolean; topic: ConversationTopicDetailDTO } {
    assertRole(
      actor,
      ['admin', 'orchestrator'],
      'Only admin and orchestrator can create or update conversation topics',
    );
    assertProjectAccess(actor, projectId);
    this.requireProjectExists(projectId);

    const data = parseOrThrow(UpsertConversationTopicSchema, input);
    assertNoSecrets(data, 'conversation topic');

    const now = nowIso();
    let targetTopicId = '';
    let created = false;

    withImmediateTransaction(this.db, () => {
      const reasonsSet = new Set<RedactionReason>();

      // Resolve & validate all message_links strictly within the same project_id
      const resolvedLinks: Array<{
        messageId: string;
        excerpt: string;
        startOffset: number | null;
        endOffset: number | null;
      }> = [];
      for (const link of data.message_links ?? []) {
        const msgRow = this.resolveMessageRowInProject(projectId, link.message_id);
        const cleanExcerpt = sanitizeConversationText(link.excerpt, { maxLength: 4000 });
        for (const r of cleanExcerpt.reasons) reasonsSet.add(r);
        resolvedLinks.push({
          messageId: String(msgRow.id),
          excerpt: cleanExcerpt.text,
          startOffset: link.start_offset ?? null,
          endOffset: link.end_offset ?? null,
        });
      }

      const cleanChangeSummary = data.change_summary
        ? sanitizeConversationText(data.change_summary, { maxLength: 1000 })
        : null;
      if (cleanChangeSummary) {
        for (const r of cleanChangeSummary.reasons) reasonsSet.add(r);
      }

      if (!data.topic_id) {
        // CREATE
        created = true;
        targetTopicId = crypto.randomUUID();
        const cleanTitle = sanitizeConversationText(data.title!, { maxLength: 240 });
        const cleanSummary = sanitizeConversationText(data.summary!, { maxLength: 40_000 });
        for (const r of cleanTitle.reasons) reasonsSet.add(r);
        for (const r of cleanSummary.reasons) reasonsSet.add(r);

        const tags = dedupeTags(data.tags ?? []);
        const linkedTaskKeys = normalizeSourceTaskKeys(data.linked_task_keys);
        const status: ConversationTopicStatus =
          data.status ?? (linkedTaskKeys.length > 0 ? 'ticketed' : 'open');
        const redactionReasons = Array.from(reasonsSet);

        this.db
          .prepare(
            `INSERT INTO conversation_topics
              (id, project_id, category, title, summary, status, version, tags_json,
               linked_task_keys_json, linked_knowledge_proposal_id, redaction_reasons_json,
               created_by_role, created_by_name, updated_by_role, updated_by_name,
               created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            targetTopicId,
            projectId,
            data.category!,
            cleanTitle.text,
            cleanSummary.text,
            status,
            JSON.stringify(tags),
            JSON.stringify(linkedTaskKeys),
            JSON.stringify(redactionReasons),
            actor.role,
            actor.name,
            actor.role,
            actor.name,
            now,
            now,
          );

        const linkStmt = this.db.prepare(
          `INSERT INTO conversation_topic_messages
            (id, project_id, topic_id, message_id, excerpt, start_offset, end_offset, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(topic_id, message_id) DO UPDATE SET
             excerpt = excluded.excerpt,
             start_offset = excluded.start_offset,
             end_offset = excluded.end_offset,
             updated_at = excluded.updated_at`,
        );
        for (const link of resolvedLinks) {
          linkStmt.run(
            crypto.randomUUID(),
            projectId,
            targetTopicId,
            link.messageId,
            link.excerpt,
            link.startOffset,
            link.endOffset,
            now,
            now,
          );
        }

        const freshRow = this.requireTopicRowInProject(projectId, targetTopicId);
        this.insertRevisionInTx({
          topicRow: freshRow,
          action: 'create',
          changeSummary:
            cleanChangeSummary?.text ||
            `Created topic with ${resolvedLinks.length} linked message(s)`,
          actor,
          createdAt: now,
        });
        this.syncTopicFtsInTx(freshRow);
      } else {
        // APPEND / MERGE / REPLACE existing topic
        const existing = this.requireTopicRowInProject(projectId, data.topic_id);
        targetTopicId = String(existing.id);
        const mode = data.mode ?? 'merge';
        const action: ConversationTopicRevisionAction =
          mode === 'append' ? 'append' : mode === 'replace' ? 'replace' : 'merge';

        const existingReasons = mergeRedactionReasons(
          parseJson<string[]>(existing.redaction_reasons_json, []),
        );
        for (const r of existingReasons) reasonsSet.add(r);

        let nextTitle = String(existing.title);
        if (data.title !== undefined) {
          const cleanTitle = sanitizeConversationText(data.title, { maxLength: 240 });
          for (const r of cleanTitle.reasons) reasonsSet.add(r);
          nextTitle = cleanTitle.text;
        }

        const nextCategory = (data.category ?? String(existing.category)) as ConversationTopicCategory;

        let nextSummary = String(existing.summary);
        if (data.summary !== undefined) {
          const cleanSummary = sanitizeConversationText(data.summary, { maxLength: 40_000 });
          for (const r of cleanSummary.reasons) reasonsSet.add(r);
          nextSummary =
            mode === 'replace'
              ? cleanSummary.text
              : mergeSummaryIncrementally(nextSummary, cleanSummary.text);
        }

        const existingTags = parseJson<string[]>(existing.tags_json, []);
        const nextTags =
          data.tags !== undefined
            ? mode === 'replace'
              ? dedupeTags(data.tags)
              : dedupeTags([...existingTags, ...data.tags])
            : existingTags;

        const existingTaskKeys = normalizeSourceTaskKeys(
          parseJson<string[]>(existing.linked_task_keys_json, []),
        );
        const nextTaskKeys =
          data.linked_task_keys !== undefined
            ? mode === 'replace'
              ? normalizeSourceTaskKeys(data.linked_task_keys)
              : normalizeSourceTaskKeys([...existingTaskKeys, ...data.linked_task_keys])
            : existingTaskKeys;

        const nextStatus = (data.status ?? String(existing.status)) as ConversationTopicStatus;
        const nextVersion = Number(existing.version) + 1;

        this.db
          .prepare(
            `UPDATE conversation_topics SET
               category = ?,
               title = ?,
               summary = ?,
               status = ?,
               version = ?,
               tags_json = ?,
               linked_task_keys_json = ?,
               redaction_reasons_json = ?,
               updated_by_role = ?,
               updated_by_name = ?,
               updated_at = ?
             WHERE id = ? AND project_id = ?`,
          )
          .run(
            nextCategory,
            nextTitle,
            nextSummary,
            nextStatus,
            nextVersion,
            JSON.stringify(nextTags),
            JSON.stringify(nextTaskKeys),
            JSON.stringify(Array.from(reasonsSet)),
            actor.role,
            actor.name,
            now,
            targetTopicId,
            projectId,
          );

        if (resolvedLinks.length > 0) {
          const linkStmt = this.db.prepare(
            `INSERT INTO conversation_topic_messages
              (id, project_id, topic_id, message_id, excerpt, start_offset, end_offset, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(topic_id, message_id) DO UPDATE SET
               excerpt = excluded.excerpt,
               start_offset = excluded.start_offset,
               end_offset = excluded.end_offset,
               updated_at = excluded.updated_at`,
          );
          for (const link of resolvedLinks) {
            linkStmt.run(
              crypto.randomUUID(),
              projectId,
              targetTopicId,
              link.messageId,
              link.excerpt,
              link.startOffset,
              link.endOffset,
              now,
              now,
            );
          }
        }

        const freshRow = this.requireTopicRowInProject(projectId, targetTopicId);
        this.insertRevisionInTx({
          topicRow: freshRow,
          action,
          changeSummary:
            cleanChangeSummary?.text ||
            `${action} topic (v${nextVersion}, +${resolvedLinks.length} linked message(s))`,
          actor,
          createdAt: now,
        });
        this.syncTopicFtsInTx(freshRow);
      }
    });

    return {
      created,
      topic: this.getTopicDetail(projectId, targetTopicId, {}, actor),
    };
  }

  // --- AC-2.6: Status Transition (4-state enum) ---

  updateTopicStatus(
    projectId: string,
    topicId: string,
    input: unknown,
    actor: AuthActor,
  ): ConversationTopicDetailDTO {
    assertRole(
      actor,
      ['admin', 'orchestrator'],
      'Only admin and orchestrator can update conversation topic status',
    );
    assertProjectAccess(actor, projectId);
    this.requireProjectExists(projectId);

    const data = parseOrThrow(UpdateConversationTopicStatusSchema, input);
    assertNoSecrets(data, 'conversation topic status');

    const now = nowIso();
    withImmediateTransaction(this.db, () => {
      const existing = this.requireTopicRowInProject(projectId, topicId);
      const prevStatus = String(existing.status);
      const nextVersion = Number(existing.version) + 1;
      const cleanNote = data.change_summary
        ? sanitizeConversationText(data.change_summary, { maxLength: 1000 }).text
        : `Status changed: ${prevStatus} -> ${data.status}`;

      this.db
        .prepare(
          `UPDATE conversation_topics SET
             status = ?,
             version = ?,
             updated_by_role = ?,
             updated_by_name = ?,
             updated_at = ?
           WHERE id = ? AND project_id = ?`,
        )
        .run(data.status, nextVersion, actor.role, actor.name, now, topicId, projectId);

      const freshRow = this.requireTopicRowInProject(projectId, topicId);
      this.insertRevisionInTx({
        topicRow: freshRow,
        action: 'status_change',
        changeSummary: cleanNote,
        actor,
        createdAt: now,
      });
    });

    return this.getTopicDetail(projectId, topicId, {}, actor);
  }

  // --- AC-3: Delete Topic (Hard Protection Against Deleting Ticketed History) ---

  deleteTopic(
    projectId: string,
    topicId: string,
    actor: AuthActor,
  ): { deleted: boolean; topic_id: string } {
    assertRole(
      actor,
      ['admin', 'orchestrator'],
      'Only admin and orchestrator can delete conversation topics',
    );
    assertProjectAccess(actor, projectId);
    this.requireProjectExists(projectId);

    withImmediateTransaction(this.db, () => {
      const existing = this.requireTopicRowInProject(projectId, topicId);
      const status = String(existing.status);
      const linkedKeys = normalizeSourceTaskKeys(
        parseJson<string[]>(existing.linked_task_keys_json, []),
      );
      if (status === 'ticketed' || linkedKeys.length > 0) {
        throw new HttpError(
          409,
          'TOPIC_TICKETED_PROTECTED',
          `Cannot delete topic "${topicId}" because it is ticketed or linked to task(s): ${linkedKeys.join(', ') || status}`,
          { linked_task_keys: linkedKeys, status },
        );
      }

      this.db
        .prepare('DELETE FROM conversation_topics WHERE id = ? AND project_id = ?')
        .run(topicId, projectId);
      this.db.prepare('DELETE FROM conversation_topics_fts WHERE topic_id = ?').run(topicId);
    });

    return { deleted: true, topic_id: topicId };
  }

  // --- AC-2.7: One-Click Convert Topic to Structured Ticket ---

  convertTopicToTicket(
    projectId: string,
    topicId: string,
    input: unknown,
    actor: AuthActor,
  ): { topic: ConversationTopicDetailDTO; task: TaskDTO; task_url: string } {
    assertRole(
      actor,
      ['admin', 'orchestrator'],
      'Only admin and orchestrator can convert a conversation topic to a ticket',
    );
    assertProjectAccess(actor, projectId);
    this.requireProjectExists(projectId);

    const data = parseOrThrow(ConvertTopicToTicketSchema, input ?? {});
    assertNoSecrets(data, 'convert topic to ticket');

    const detail = this.getTopicDetail(projectId, topicId, {}, actor);
    if (
      !data.force_new &&
      (detail.status === 'ticketed' || detail.linked_task_keys.length > 0)
    ) {
      throw new HttpError(
        409,
        'TOPIC_ALREADY_TICKETED',
        `Conversation topic "${topicId}" is already linked to ticket(s): ${detail.linked_task_keys.join(', ') || 'ticketed'}. Pass force_new=true to create another ticket.`,
        { linked_task_keys: detail.linked_task_keys },
      );
    }

    const excerptsSection =
      detail.messages.length > 0
        ? [
            '',
            '## 关联对话摘录',
            ...detail.messages.map(
              (m, idx) =>
                `${idx + 1}. [${m.source}/${m.sender} @ ${m.sent_at}] (${m.external_msg_id}): ${m.excerpt}`,
            ),
          ].join('\n')
        : '';

    const defaultDescription = [
      `> 来源项目对话议题：\`${detail.id}\`（分类：\`${detail.category}\`，版本：v${detail.version}）`,
      '',
      '## 议题摘要',
      detail.summary,
      excerptsSection,
    ]
      .filter(Boolean)
      .join('\n');

    const taskPayload = {
      title: data.title ?? detail.title,
      description: data.description ?? defaultDescription,
      type: data.type ?? defaultTaskTypeForCategory(detail.category),
      priority: data.priority ?? 2,
      status: data.status ?? 'ready',
      auto_dispatch: data.auto_dispatch ?? true,
      acceptance_criteria: data.acceptance_criteria ?? [],
      target_repos: data.target_repos ?? [],
      related_to: normalizeSourceTaskKeys([...(data.related_to ?? []), ...detail.linked_task_keys]),
      ...(data.reporter_name ? { reporter_name: data.reporter_name } : {}),
    };

    const task = this.service.createTask(projectId, taskPayload, actor);

    const now = nowIso();
    withImmediateTransaction(this.db, () => {
      const existing = this.requireTopicRowInProject(projectId, topicId);
      const existingKeys = normalizeSourceTaskKeys(
        parseJson<string[]>(existing.linked_task_keys_json, []),
      );
      const nextKeys = normalizeSourceTaskKeys([...existingKeys, task.key]);
      const nextVersion = Number(existing.version) + 1;

      this.db
        .prepare(
          `UPDATE conversation_topics SET
             status = 'ticketed',
             linked_task_keys_json = ?,
             version = ?,
             updated_by_role = ?,
             updated_by_name = ?,
             updated_at = ?
           WHERE id = ? AND project_id = ?`,
        )
        .run(
          JSON.stringify(nextKeys),
          nextVersion,
          actor.role,
          actor.name,
          now,
          topicId,
          projectId,
        );

      const freshRow = this.requireTopicRowInProject(projectId, topicId);
      this.insertRevisionInTx({
        topicRow: freshRow,
        action: 'convert_ticket',
        changeSummary: `Converted topic to ticket ${task.key} (/tasks/${task.key})`,
        actor,
        createdAt: now,
      });
      this.syncTopicFtsInTx(freshRow);
    });

    return {
      topic: this.getTopicDetail(projectId, topicId, {}, actor),
      task,
      task_url: `/tasks/${task.key}`,
    };
  }

  // --- AC-2.8: One-Click Promote Topic to Project Knowledge Proposal ---

  promoteTopicToKnowledge(
    projectId: string,
    topicId: string,
    input: unknown,
    actor: AuthActor,
  ): { topic: ConversationTopicDetailDTO; proposal: KnowledgeProposalDTO } {
    assertRole(
      actor,
      ['admin', 'orchestrator'],
      'Only admin and orchestrator can promote a conversation topic to a knowledge proposal',
    );
    assertProjectAccess(actor, projectId);
    this.requireProjectExists(projectId);

    const data = parseOrThrow(PromoteTopicToKnowledgeSchema, input ?? {});
    assertNoSecrets(data, 'promote topic to knowledge');

    const detail = this.getTopicDetail(projectId, topicId, {}, actor);
    const targetSlug = data.target_slug ?? deriveKnowledgeSlugFromTopic(detail.id);
    const title = data.title ?? deriveOneLiner(detail.title, detail.title, 160);
    const kind = data.kind ?? defaultKnowledgeKindForCategory(detail.category);
    const oneLiner = data.one_liner ?? deriveOneLiner(detail.summary, detail.title);

    const excerptsBlock =
      detail.messages.length > 0
        ? [
            '',
            '## 原始对话摘录',
            ...detail.messages.map(
              (m) => `- **${m.sender}** (${m.source}, ${m.sent_at}): ${m.excerpt}`,
            ),
          ].join('\n')
        : '';

    const defaultContent = [
      `# ${title}`,
      '',
      detail.summary,
      excerptsBlock,
      '',
      `> 来源项目对话议题：\`${detail.id}\`（v${detail.version}）`,
    ]
      .filter(Boolean)
      .join('\n');

    const proposal = this.service.proposeKnowledgeEntry(
      projectId,
      {
        action: data.action ?? 'create',
        target_slug: targetSlug,
        title,
        kind,
        ...(data.priority !== undefined ? { priority: data.priority } : {}),
        one_liner: oneLiner,
        content: data.content ?? defaultContent,
        tags: dedupeTags([...detail.tags, ...(data.tags ?? []), `conv:${detail.category}`]),
        source_task_keys: normalizeSourceTaskKeys([
          ...detail.linked_task_keys,
          ...(data.source_task_keys ?? []),
        ]),
        rationale:
          data.rationale ??
          `Promoted from project conversation topic "${detail.title}" (${detail.id}, v${detail.version})`,
      },
      actor,
    );

    const now = nowIso();
    withImmediateTransaction(this.db, () => {
      const existing = this.requireTopicRowInProject(projectId, topicId);
      const nextVersion = Number(existing.version) + 1;
      this.db
        .prepare(
          `UPDATE conversation_topics SET
             linked_knowledge_proposal_id = ?,
             version = ?,
             updated_by_role = ?,
             updated_by_name = ?,
             updated_at = ?
           WHERE id = ? AND project_id = ?`,
        )
        .run(proposal.id, nextVersion, actor.role, actor.name, now, topicId, projectId);

      const freshRow = this.requireTopicRowInProject(projectId, topicId);
      this.insertRevisionInTx({
        topicRow: freshRow,
        action: 'promote_knowledge',
        changeSummary: `Promoted to knowledge proposal "${proposal.target_slug}" (${proposal.id})`,
        actor,
        createdAt: now,
      });
    });

    return {
      topic: this.getTopicDetail(projectId, topicId, {}, actor),
      proposal,
    };
  }
}
