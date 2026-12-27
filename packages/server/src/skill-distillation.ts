import crypto from 'node:crypto';
import {
  ReviewSkillDistillationCandidateSchema,
  SKILL_CANDIDATE_TAG,
  SKILL_DISTILLATION_DEFAULT_COOLDOWN_DAYS,
  SKILL_DISTILLATION_DEFAULT_WINDOW_DAYS,
  SKILL_DISTILLATION_DEFAULT_WINDOW_TASKS,
  SKILL_DISTILLATION_MIN_DISTINCT_TASKS,
  SKILL_DISTILLATION_SNAPSHOT_SUMMARY_LIMIT,
  ScanSkillDistillationSchema,
  extractCandidatePathsFromText,
  mergeRedactionReasons,
  normalizeCommandPattern,
  normalizeRetryErrorPattern,
  normalizeScriptPathPattern,
  normalizeSourceTaskKeys,
  redactBody,
  sanitizeSkillSlug,
  type AcceptanceCriterion,
  type RedactionReason,
  type SkillDistillationCandidateCountsDTO,
  type SkillDistillationCandidateDTO,
  type SkillDistillationCandidateListResponse,
  type SkillDistillationScanPatternPreviewDTO,
  type SkillDistillationScanResponse,
  type SkillDistillationScope,
  type SkillDistillationSignalType,
  type SkillDistillationSnapshotDTO,
  type SkillDistillationStatus,
  type SnapshotDetailLevel,
  type SubmitRunReportInput,
  type TaskDTO,
} from '@agent-pm/shared';
import type { AuthActor } from './auth.js';
import { boolToInt, parseJson, withImmediateTransaction, type Db } from './db.js';
import { HttpError } from './errors.js';

type Row = Record<string, unknown>;

const MS_PER_DAY = 86_400_000;
const MAX_STORED_PATHS = 20;
const MAX_STORED_COMMANDS = 12;
const MAX_STORED_SNIPPETS = 10;
const MAX_STORED_TASK_KEYS = 30;
const MAX_SNAPSHOT_PATHS = 5;
const MAX_SNAPSHOT_COMMANDS = 3;
const MAX_SNAPSHOT_TASK_KEYS = 8;

function dedupeStrings(items: readonly string[], limit: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const val = raw.trim();
    if (!val) continue;
    if (seen.has(val)) continue;
    seen.add(val);
    out.push(val);
    if (out.length >= limit) break;
  }
  return out;
}

function sanitizeText(
  raw: string,
  maxLength = 500,
): { text: string; reasons: RedactionReason[] } {
  const res = redactBody(raw, { maxLength, truncate: true });
  return { text: res.text, reasons: res.redaction_reasons };
}

export function toSkillDistillationCandidateDTO(row: Row): SkillDistillationCandidateDTO {
  return {
    id: String(row.id),
    project_id: String(row.project_id),
    pattern_key: String(row.pattern_key),
    global_pattern_key: String(row.global_pattern_key),
    signal_type: String(row.signal_type) as SkillDistillationSignalType,
    pattern_summary: String(row.pattern_summary),
    status: String(row.status) as SkillDistillationStatus,
    recommended_scope: (row.recommended_scope === 'global_candidate'
      ? 'global_candidate'
      : 'project') as SkillDistillationScope,
    target_skill_hint: String(row.target_skill_hint ?? ''),
    source_task_keys: normalizeSourceTaskKeys(parseJson<string[]>(row.source_task_keys_json, [])),
    repeated_paths: parseJson<string[]>(row.repeated_paths_json, []),
    repeated_commands: parseJson<string[]>(row.repeated_commands_json, []),
    evidence_snippets: parseJson<string[]>(row.evidence_snippets_json, []),
    proposal_ids: parseJson<string[]>(row.proposal_ids_json, []),
    matched_project_ids: parseJson<string[]>(row.matched_project_ids_json, []),
    hit_count: Number(row.hit_count ?? 1),
    last_detected_at: String(row.last_detected_at),
    cooldown_until:
      row.cooldown_until === null || row.cooldown_until === undefined
        ? null
        : String(row.cooldown_until),
    cooldown_task_count: Number(row.cooldown_task_count ?? 0),
    linked_task_key:
      row.linked_task_key === null || row.linked_task_key === undefined
        ? null
        : String(row.linked_task_key),
    linked_task_id:
      row.linked_task_id === null || row.linked_task_id === undefined
        ? null
        : String(row.linked_task_id),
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
    redaction_reasons: mergeRedactionReasons(parseJson<string[]>(row.redaction_reasons_json, [])),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export function toSkillDistillationSnapshotDTO(row: Row): SkillDistillationSnapshotDTO {
  const dto = toSkillDistillationCandidateDTO(row);
  return {
    candidate_id: dto.id,
    pattern_key: dto.pattern_key,
    signal_type: dto.signal_type,
    pattern_summary: dto.pattern_summary,
    source_task_keys: dto.source_task_keys.slice(0, MAX_SNAPSHOT_TASK_KEYS),
    repeated_paths: dto.repeated_paths.slice(0, MAX_SNAPSHOT_PATHS),
    repeated_commands: dto.repeated_commands.slice(0, MAX_SNAPSHOT_COMMANDS),
    recommended_scope: dto.recommended_scope,
    matched_project_ids: dto.matched_project_ids,
    target_skill_hint: dto.target_skill_hint,
    status: dto.status,
    linked_task_key: dto.linked_task_key,
  };
}

export function buildSkillDistillationProjectSnapshot(
  db: Db,
  projectId: string,
  detailLevel: SnapshotDetailLevel = 'summary',
): {
  pending_skill_distillation_count: number;
  skill_distillation_candidates: SkillDistillationSnapshotDTO[];
} {
  const countRow = db
    .prepare(
      "SELECT COUNT(*) AS cnt FROM skill_distillation_candidates WHERE project_id = ? AND status = 'pending'",
    )
    .get(projectId) as { cnt: number } | undefined;
  const pendingCount = countRow ? Number(countRow.cnt) : 0;

  if (pendingCount === 0) {
    return {
      pending_skill_distillation_count: 0,
      skill_distillation_candidates: [],
    };
  }

  const limit = detailLevel === 'full' ? 50 : SKILL_DISTILLATION_SNAPSHOT_SUMMARY_LIMIT;
  const rows = db
    .prepare(
      `SELECT * FROM skill_distillation_candidates
       WHERE project_id = ? AND status = 'pending'
       ORDER BY hit_count DESC, updated_at DESC
       LIMIT ?`,
    )
    .all(projectId, limit) as Row[];

  return {
    pending_skill_distillation_count: pendingCount,
    skill_distillation_candidates: rows.map(toSkillDistillationSnapshotDTO),
  };
}

export function listSkillDistillationCandidatesQuery(
  db: Db,
  projectId: string,
  filters: {
    status?: string;
    limit?: number;
    offset?: number;
  },
): SkillDistillationCandidateListResponse {
  const status = filters.status?.trim() || 'pending';
  const limit = Math.min(200, Math.max(1, filters.limit ?? 50));
  const offset = Math.max(0, filters.offset ?? 0);

  const countRows = db
    .prepare(
      `SELECT status, COUNT(*) AS cnt
       FROM skill_distillation_candidates
       WHERE project_id = ?
       GROUP BY status`,
    )
    .all(projectId) as Array<{ status: string; cnt: number }>;

  const counts: SkillDistillationCandidateCountsDTO = {
    pending: 0,
    approved: 0,
    rejected: 0,
    ignored: 0,
  };
  for (const r of countRows) {
    const s = String(r.status);
    if (s === 'pending' || s === 'approved' || s === 'rejected' || s === 'ignored') {
      counts[s] = Number(r.cnt);
    }
  }

  let where = 'WHERE project_id = ?';
  const params: Array<string | number> = [projectId];
  if (status !== 'all') {
    where += ' AND status = ?';
    params.push(status);
  }

  const totalRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM skill_distillation_candidates ${where}`)
    .get(...params) as { cnt: number } | undefined;
  const total = totalRow ? Number(totalRow.cnt) : 0;

  const rows = db
    .prepare(
      `SELECT * FROM skill_distillation_candidates
       ${where}
       ORDER BY
         CASE status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 WHEN 'ignored' THEN 2 ELSE 3 END ASC,
         hit_count DESC,
         updated_at DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, offset) as Row[];

  return {
    candidates: rows.map(toSkillDistillationCandidateDTO),
    total,
    counts,
    limit,
    offset,
  };
}

// --- 0-Token Pattern Aggregation Engine ---

interface PatternAccumulator {
  pattern_key: string;
  global_pattern_key: string;
  signal_type: SkillDistillationSignalType;
  pattern_summary: string;
  target_skill_hint: string;
  taskKeys: Set<string>;
  paths: Set<string>;
  commands: Set<string>;
  snippets: Set<string>;
  proposalIds: Set<string>;
  redactionReasons: Set<RedactionReason>;
  forceEmitFromProposal: boolean;
}

function getOrCreateAcc(
  map: Map<string, PatternAccumulator>,
  init: {
    pattern_key: string;
    global_pattern_key: string;
    signal_type: SkillDistillationSignalType;
    pattern_summary: string;
    target_skill_hint: string;
  },
): PatternAccumulator {
  const existing = map.get(init.pattern_key);
  if (existing) return existing;
  const acc: PatternAccumulator = {
    ...init,
    taskKeys: new Set<string>(),
    paths: new Set<string>(),
    commands: new Set<string>(),
    snippets: new Set<string>(),
    proposalIds: new Set<string>(),
    redactionReasons: new Set<RedactionReason>(),
    forceEmitFromProposal: false,
  };
  map.set(init.pattern_key, acc);
  return acc;
}

function resolveCrossProjectMatches(
  db: Db,
  projectId: string,
  globalPatternKey: string,
): { scope: SkillDistillationScope; matchedProjectIds: string[] } {
  const rows = db
    .prepare(
      `SELECT DISTINCT project_id
       FROM skill_distillation_candidates
       WHERE global_pattern_key = ?`,
    )
    .all(globalPatternKey) as Array<{ project_id: string }>;

  const set = new Set<string>([projectId]);
  for (const r of rows) {
    if (r.project_id) set.add(String(r.project_id));
  }
  const matchedProjectIds = Array.from(set).sort();
  return {
    scope: matchedProjectIds.length >= 2 ? 'global_candidate' : 'project',
    matchedProjectIds,
  };
}

function syncCrossProjectScopeInTx(db: Db, globalPatternKey: string, now: string): void {
  const rows = db
    .prepare(
      `SELECT DISTINCT project_id
       FROM skill_distillation_candidates
       WHERE global_pattern_key = ?`,
    )
    .all(globalPatternKey) as Array<{ project_id: string }>;

  const matchedProjectIds = Array.from(
    new Set(rows.map((r) => String(r.project_id)).filter(Boolean)),
  ).sort();
  const nextScope: SkillDistillationScope =
    matchedProjectIds.length >= 2 ? 'global_candidate' : 'project';

  db.prepare(
    `UPDATE skill_distillation_candidates
     SET recommended_scope = ?, matched_project_ids_json = ?, updated_at = ?
     WHERE global_pattern_key = ?`,
  ).run(nextScope, JSON.stringify(matchedProjectIds), now, globalPatternKey);
}

export function scanSkillDistillationForProject(
  db: Db,
  params: {
    projectId: string;
    input?: unknown;
    now: string;
    actor?: AuthActor;
    recordEventFn?: (event: {
      project_id: string;
      actor_role: string;
      actor_name: string;
      actor_user_id?: string | null;
      event_type: string;
      payload: Record<string, unknown>;
      created_at: string;
    }) => void;
  },
): SkillDistillationScanResponse {
  const t0 = performance.now();
  const parsed = ScanSkillDistillationSchema.parse(params.input ?? {});
  const nowMs = Date.parse(params.now);
  const cutoffIso = new Date(nowMs - parsed.window_days * MS_PER_DAY).toISOString();

  // 1. Fetch recent tasks with run reports in this project (up to window_tasks within window_days)
  const reportRows = db
    .prepare(
      `SELECT rr.id AS report_id, rr.run_id, rr.task_id, rr.report_json, rr.created_at AS report_created_at,
              t.key AS task_key, t.title AS task_title
       FROM run_reports rr
       JOIN tasks t ON t.id = rr.task_id
       WHERE t.project_id = ? AND rr.created_at >= ?
       ORDER BY rr.created_at DESC
       LIMIT ?`,
    )
    .all(params.projectId, cutoffIso, parsed.window_tasks * 3) as Row[];

  // Group by task_key, keeping up to window_tasks distinct recent tasks
  const seenTasks = new Set<string>();
  const scopedReports: Array<{
    taskKey: string;
    taskTitle: string;
    report: SubmitRunReportInput;
  }> = [];

  for (const row of reportRows) {
    const taskKey = String(row.task_key).toUpperCase();
    if (!seenTasks.has(taskKey)) {
      if (seenTasks.size >= parsed.window_tasks) continue;
      seenTasks.add(taskKey);
    }
    const report = parseJson<SubmitRunReportInput | null>(row.report_json, null);
    if (!report) continue;
    scopedReports.push({
      taskKey,
      taskTitle: String(row.task_title ?? ''),
      report,
    });
  }

  const patterns = new Map<string, PatternAccumulator>();

  // 1a. Scan run reports for repeated script paths & repeated multi-step commands
  for (const item of scopedReports) {
    const { taskKey, report } = item;

    // Collect candidate paths from diff_summary.repos[].changed_files AND implementation_diffs[]
    const rawPaths = new Set<string>();
    for (const repoDiff of report.diff_summary?.repos ?? []) {
      for (const filePath of repoDiff.changed_files ?? []) {
        rawPaths.add(filePath);
      }
    }
    for (const diffItem of report.implementation_diffs ?? []) {
      for (const p of extractCandidatePathsFromText(
        `${diffItem.summary} ${diffItem.reason} ${diffItem.impact}`,
      )) {
        rawPaths.add(p);
      }
    }

    for (const rawPath of rawPaths) {
      const normalized = normalizeScriptPathPattern(rawPath);
      if (!normalized) continue;
      const acc = getOrCreateAcc(patterns, {
        pattern_key: normalized.pattern_key,
        global_pattern_key: normalized.global_pattern_key,
        signal_type: 'repeated_script',
        pattern_summary: `多单重复新增结构相似脚本模式：${normalized.normalized_path}`,
        target_skill_hint: normalized.target_skill_hint,
      });
      acc.taskKeys.add(taskKey);
      const pathSan = sanitizeText(normalized.raw_path, 220);
      acc.paths.add(pathSan.text);
      for (const r of pathSan.reasons) acc.redactionReasons.add(r);
      acc.snippets.add(`${taskKey}: ${pathSan.text}`);
    }

    // Collect repeated multi-step commands from test_results & build_results
    const rawCommands: string[] = [];
    for (const tr of report.test_results ?? []) {
      if (tr.command) rawCommands.push(tr.command);
    }
    for (const br of report.build_results ?? []) {
      if (br.command) rawCommands.push(br.command);
    }

    for (const rawCmd of rawCommands) {
      const normalized = normalizeCommandPattern(rawCmd);
      if (!normalized) continue;
      const acc = getOrCreateAcc(patterns, {
        pattern_key: normalized.pattern_key,
        global_pattern_key: normalized.global_pattern_key,
        signal_type: 'repeated_command',
        pattern_summary: `多单重复执行同类多步命令链路：${normalized.normalized_command}`,
        target_skill_hint: normalized.target_skill_hint,
      });
      acc.taskKeys.add(taskKey);
      const cmdSan = sanitizeText(normalized.raw_command, 260);
      acc.commands.add(cmdSan.text);
      for (const r of cmdSan.reasons) acc.redactionReasons.add(r);
      acc.snippets.add(`${taskKey}: ${cmdSan.text}`);
    }
  }

  // 1b. Scan recent failure handoffs for recurring toolchain/retry pitfalls across >= 2 tasks
  const handoffRows = db
    .prepare(
      `SELECT task_key, failure_mode, truncated_error, last_activity
       FROM run_failure_handoffs
       WHERE project_id = ? AND created_at >= ?
       ORDER BY created_at DESC
       LIMIT ?`,
    )
    .all(params.projectId, cutoffIso, parsed.window_tasks * 3) as Row[];

  for (const hr of handoffRows) {
    const taskKey = String(hr.task_key).toUpperCase();
    const errorText = String(hr.truncated_error || hr.last_activity || '');
    const normalized = normalizeRetryErrorPattern(String(hr.failure_mode ?? ''), errorText);
    if (!normalized) continue;
    const acc = getOrCreateAcc(patterns, {
      pattern_key: normalized.pattern_key,
      global_pattern_key: normalized.global_pattern_key,
      signal_type: 'repeated_command',
      pattern_summary: normalized.summary,
      target_skill_hint: normalized.target_skill_hint,
    });
    acc.taskKeys.add(taskKey);
    const errSan = sanitizeText(errorText, 220);
    acc.commands.add(`[${String(hr.failure_mode)}] ${errSan.text}`);
    for (const r of errSan.reasons) acc.redactionReasons.add(r);
    acc.snippets.add(`${taskKey} (${String(hr.failure_mode)}): ${errSan.text}`);
  }

  // 2. Aggregate worker proactive proposals tagged with `skill-candidate`
  const proposalRows = db
    .prepare(
      `SELECT id, target_slug, title, summary, one_liner, content, rationale,
              tags_json, source_task_keys_json, created_at
       FROM knowledge_proposals
       WHERE project_id = ? AND status != 'withdrawn' AND created_at >= ?
       ORDER BY updated_at DESC
       LIMIT 100`,
    )
    .all(params.projectId, cutoffIso) as Row[];

  let scannedProposalsCount = 0;
  for (const pr of proposalRows) {
    const tags = parseJson<string[]>(pr.tags_json, []);
    const hasSkillCandidateTag = tags.some(
      (t) => t.trim().toLowerCase() === SKILL_CANDIDATE_TAG,
    );
    if (!hasSkillCandidateTag) continue;
    scannedProposalsCount += 1;

    const proposalId = String(pr.id);
    const targetSlug = String(pr.target_slug);
    const title = String(pr.title ?? targetSlug);
    const rationale = String(pr.rationale ?? '');
    const content = String(pr.content ?? '');
    const sourceTaskKeys = normalizeSourceTaskKeys(
      parseJson<string[]>(pr.source_task_keys_json, []),
    );

    // Check if the proposal references script paths that match an already-sniffed pattern (or normalize cleanly)
    const mentionedPaths = extractCandidatePathsFromText(`${rationale}\n${content}`);
    let matchedAcc: PatternAccumulator | null = null;

    for (const mp of mentionedPaths) {
      const sp = normalizeScriptPathPattern(mp);
      if (sp && patterns.has(sp.pattern_key)) {
        matchedAcc = patterns.get(sp.pattern_key)!;
        const pathSan = sanitizeText(sp.raw_path, 220);
        matchedAcc.paths.add(pathSan.text);
        for (const r of pathSan.reasons) matchedAcc.redactionReasons.add(r);
        break;
      }
    }

    if (!matchedAcc) {
      // Check if proposal mentions script paths that normalize to a single script pattern
      const firstScriptPattern = mentionedPaths
        .map((mp) => normalizeScriptPathPattern(mp))
        .find((sp): sp is NonNullable<typeof sp> => sp !== null);

      const pKey = firstScriptPattern
        ? firstScriptPattern.pattern_key
        : `proposal:${sanitizeSkillSlug(targetSlug, 'skill-candidate')}`;
      const gKey = firstScriptPattern
        ? firstScriptPattern.global_pattern_key
        : pKey;
      const summarySan = sanitizeText(
        `Worker 主动提炼提案「${title}」：${rationale || String(pr.one_liner || pr.summary || targetSlug)}`,
        240,
      );

      matchedAcc = getOrCreateAcc(patterns, {
        pattern_key: pKey,
        global_pattern_key: gKey,
        signal_type: 'worker_proposal',
        pattern_summary: summarySan.text,
        target_skill_hint: sanitizeSkillSlug(targetSlug, 'project-skill-helper'),
      });
      for (const r of summarySan.reasons) matchedAcc.redactionReasons.add(r);
      for (const mp of mentionedPaths) {
        const sp = normalizeScriptPathPattern(mp);
        if (sp) {
          const pathSan = sanitizeText(sp.raw_path, 220);
          matchedAcc.paths.add(pathSan.text);
          for (const r of pathSan.reasons) matchedAcc.redactionReasons.add(r);
        }
      }
    }

    matchedAcc.forceEmitFromProposal = true;
    matchedAcc.proposalIds.add(proposalId);
    for (const tk of sourceTaskKeys) {
      matchedAcc.taskKeys.add(tk);
    }
    const snippetSan = sanitizeText(`提案 ${targetSlug}: ${rationale || title}`, 220);
    matchedAcc.snippets.add(snippetSan.text);
    for (const r of snippetSan.reasons) matchedAcc.redactionReasons.add(r);
  }

  // 3. Filter qualified candidates (>= 2 distinct tasks, OR explicit worker skill-candidate proposal)
  const qualified = Array.from(patterns.values()).filter(
    (acc) =>
      acc.taskKeys.size >= SKILL_DISTILLATION_MIN_DISTINCT_TASKS || acc.forceEmitFromProposal,
  );

  let createdCount = 0;
  let updatedCount = 0;
  let suppressedCount = 0;
  const previews: SkillDistillationScanPatternPreviewDTO[] = [];
  const touchedGlobalKeys = new Set<string>();

  const processCandidates = () => {
    for (const acc of qualified) {
      const existingRow = db
        .prepare(
          'SELECT * FROM skill_distillation_candidates WHERE project_id = ? AND pattern_key = ?',
        )
        .get(params.projectId, acc.pattern_key) as Row | undefined;

      const sortedTaskKeys = normalizeSourceTaskKeys(Array.from(acc.taskKeys))
        .sort()
        .slice(0, MAX_STORED_TASK_KEYS);
      const repeatedPaths = dedupeStrings(Array.from(acc.paths), MAX_STORED_PATHS);
      const repeatedCommands = dedupeStrings(Array.from(acc.commands), MAX_STORED_COMMANDS);
      const evidenceSnippets = dedupeStrings(Array.from(acc.snippets), MAX_STORED_SNIPPETS);
      const proposalIds = dedupeStrings(Array.from(acc.proposalIds), 20);
      const cross = resolveCrossProjectMatches(db, params.projectId, acc.global_pattern_key);

      if (!existingRow) {
        if (parsed.dry_run) {
          previews.push({
            pattern_key: acc.pattern_key,
            global_pattern_key: acc.global_pattern_key,
            signal_type: acc.signal_type,
            pattern_summary: acc.pattern_summary,
            source_task_keys: sortedTaskKeys,
            repeated_paths: repeatedPaths,
            repeated_commands: repeatedCommands,
            recommended_scope: cross.scope,
            matched_project_ids: cross.matchedProjectIds,
            target_skill_hint: acc.target_skill_hint,
            action: 'preview',
            existing_candidate_id: null,
            existing_status: null,
            linked_task_key: null,
            cooldown_until: null,
          });
          continue;
        }

        const id = crypto.randomUUID();
        const hitCount = Math.max(sortedTaskKeys.length, proposalIds.length, 1);
        db.prepare(
          `INSERT INTO skill_distillation_candidates
            (id, project_id, pattern_key, global_pattern_key, signal_type, pattern_summary,
             status, recommended_scope, target_skill_hint, source_task_keys_json,
             repeated_paths_json, repeated_commands_json, evidence_snippets_json,
             proposal_ids_json, matched_project_ids_json, hit_count, last_detected_at,
             cooldown_until, cooldown_task_count, linked_task_key, linked_task_id,
             redaction_reasons_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, NULL, NULL, ?, ?, ?)`,
        ).run(
          id,
          params.projectId,
          acc.pattern_key,
          acc.global_pattern_key,
          acc.signal_type,
          acc.pattern_summary,
          cross.scope,
          acc.target_skill_hint,
          JSON.stringify(sortedTaskKeys),
          JSON.stringify(repeatedPaths),
          JSON.stringify(repeatedCommands),
          JSON.stringify(evidenceSnippets),
          JSON.stringify(proposalIds),
          JSON.stringify(cross.matchedProjectIds),
          hitCount,
          params.now,
          JSON.stringify(Array.from(acc.redactionReasons)),
          params.now,
          params.now,
        );

        touchedGlobalKeys.add(acc.global_pattern_key);
        createdCount += 1;
        previews.push({
          pattern_key: acc.pattern_key,
          global_pattern_key: acc.global_pattern_key,
          signal_type: acc.signal_type,
          pattern_summary: acc.pattern_summary,
          source_task_keys: sortedTaskKeys,
          repeated_paths: repeatedPaths,
          repeated_commands: repeatedCommands,
          recommended_scope: cross.scope,
          matched_project_ids: cross.matchedProjectIds,
          target_skill_hint: acc.target_skill_hint,
          action: 'create',
          existing_candidate_id: id,
          existing_status: 'pending',
          linked_task_key: null,
          cooldown_until: null,
        });
        continue;
      }

      const existing = toSkillDistillationCandidateDTO(existingRow);
      const mergedTaskKeys = normalizeSourceTaskKeys([
        ...existing.source_task_keys,
        ...sortedTaskKeys,
      ])
        .sort()
        .slice(0, MAX_STORED_TASK_KEYS);
      const mergedPaths = dedupeStrings(
        [...existing.repeated_paths, ...repeatedPaths],
        MAX_STORED_PATHS,
      );
      const mergedCommands = dedupeStrings(
        [...existing.repeated_commands, ...repeatedCommands],
        MAX_STORED_COMMANDS,
      );
      const mergedSnippets = dedupeStrings(
        [...existing.evidence_snippets, ...evidenceSnippets],
        MAX_STORED_SNIPPETS,
      );
      const mergedProposalIds = dedupeStrings(
        [...existing.proposal_ids, ...proposalIds],
        20,
      );
      const mergedReasons = mergeRedactionReasons(
        existing.redaction_reasons,
        Array.from(acc.redactionReasons),
      );
      const hitCount = Math.max(mergedTaskKeys.length, mergedProposalIds.length, existing.hit_count);

      const inCooldown =
        existing.cooldown_until !== null && Date.parse(existing.cooldown_until) > nowMs;

      if (existing.status === 'approved' || existing.linked_task_key) {
        // Already approved & linked to a ticket: never create duplicates or re-open during cooldown
        suppressedCount += 1;
        if (!parsed.dry_run) {
          touchedGlobalKeys.add(acc.global_pattern_key);
        }
        previews.push({
          pattern_key: existing.pattern_key,
          global_pattern_key: existing.global_pattern_key,
          signal_type: existing.signal_type,
          pattern_summary: existing.pattern_summary,
          source_task_keys: mergedTaskKeys,
          repeated_paths: mergedPaths,
          repeated_commands: mergedCommands,
          recommended_scope: cross.scope,
          matched_project_ids: cross.matchedProjectIds,
          target_skill_hint: existing.target_skill_hint,
          action: 'already_approved',
          existing_candidate_id: existing.id,
          existing_status: existing.status,
          linked_task_key: existing.linked_task_key,
          cooldown_until: existing.cooldown_until,
        });
        continue;
      }

      if (existing.status === 'rejected' || existing.status === 'ignored') {
        const hasEnoughNewTasksAfterCooldown =
          !inCooldown &&
          mergedTaskKeys.length >=
            existing.cooldown_task_count + SKILL_DISTILLATION_MIN_DISTINCT_TASKS;

        if (!hasEnoughNewTasksAfterCooldown) {
          suppressedCount += 1;
          previews.push({
            pattern_key: existing.pattern_key,
            global_pattern_key: existing.global_pattern_key,
            signal_type: existing.signal_type,
            pattern_summary: existing.pattern_summary,
            source_task_keys: mergedTaskKeys,
            repeated_paths: mergedPaths,
            repeated_commands: mergedCommands,
            recommended_scope: cross.scope,
            matched_project_ids: cross.matchedProjectIds,
            target_skill_hint: existing.target_skill_hint,
            action: 'suppressed_cooldown',
            existing_candidate_id: existing.id,
            existing_status: existing.status,
            linked_task_key: null,
            cooldown_until: existing.cooldown_until,
          });
          continue;
        }

        // Cooldown expired AND >= 2 new distinct tasks hit the pattern -> revive to pending
        if (!parsed.dry_run) {
          db.prepare(
            `UPDATE skill_distillation_candidates SET
              status = 'pending',
              recommended_scope = ?,
              source_task_keys_json = ?,
              repeated_paths_json = ?,
              repeated_commands_json = ?,
              evidence_snippets_json = ?,
              proposal_ids_json = ?,
              matched_project_ids_json = ?,
              hit_count = ?,
              last_detected_at = ?,
              cooldown_until = NULL,
              redaction_reasons_json = ?,
              updated_at = ?
             WHERE id = ?`,
          ).run(
            cross.scope,
            JSON.stringify(mergedTaskKeys),
            JSON.stringify(mergedPaths),
            JSON.stringify(mergedCommands),
            JSON.stringify(mergedSnippets),
            JSON.stringify(mergedProposalIds),
            JSON.stringify(cross.matchedProjectIds),
            hitCount,
            params.now,
            JSON.stringify(mergedReasons),
            params.now,
            existing.id,
          );
          touchedGlobalKeys.add(acc.global_pattern_key);
          updatedCount += 1;
        }
        previews.push({
          pattern_key: existing.pattern_key,
          global_pattern_key: existing.global_pattern_key,
          signal_type: existing.signal_type,
          pattern_summary: existing.pattern_summary,
          source_task_keys: mergedTaskKeys,
          repeated_paths: mergedPaths,
          repeated_commands: mergedCommands,
          recommended_scope: cross.scope,
          matched_project_ids: cross.matchedProjectIds,
          target_skill_hint: existing.target_skill_hint,
          action: parsed.dry_run ? 'preview' : 'update',
          existing_candidate_id: existing.id,
          existing_status: 'pending',
          linked_task_key: null,
          cooldown_until: null,
        });
        continue;
      }

      // Existing status === 'pending' -> merge incrementally in-place
      if (!parsed.dry_run) {
        db.prepare(
          `UPDATE skill_distillation_candidates SET
            recommended_scope = ?,
            source_task_keys_json = ?,
            repeated_paths_json = ?,
            repeated_commands_json = ?,
            evidence_snippets_json = ?,
            proposal_ids_json = ?,
            matched_project_ids_json = ?,
            hit_count = ?,
            last_detected_at = ?,
            redaction_reasons_json = ?,
            updated_at = ?
           WHERE id = ?`,
        ).run(
          cross.scope,
          JSON.stringify(mergedTaskKeys),
          JSON.stringify(mergedPaths),
          JSON.stringify(mergedCommands),
          JSON.stringify(mergedSnippets),
          JSON.stringify(mergedProposalIds),
          JSON.stringify(cross.matchedProjectIds),
          hitCount,
          params.now,
          JSON.stringify(mergedReasons),
          params.now,
          existing.id,
        );
        touchedGlobalKeys.add(acc.global_pattern_key);
        updatedCount += 1;
      }

      previews.push({
        pattern_key: existing.pattern_key,
        global_pattern_key: existing.global_pattern_key,
        signal_type: existing.signal_type,
        pattern_summary: existing.pattern_summary,
        source_task_keys: mergedTaskKeys,
        repeated_paths: mergedPaths,
        repeated_commands: mergedCommands,
        recommended_scope: cross.scope,
        matched_project_ids: cross.matchedProjectIds,
        target_skill_hint: existing.target_skill_hint,
        action: parsed.dry_run ? 'preview' : 'update',
        existing_candidate_id: existing.id,
        existing_status: existing.status,
        linked_task_key: existing.linked_task_key,
        cooldown_until: existing.cooldown_until,
      });
    }

    if (!parsed.dry_run) {
      for (const gKey of touchedGlobalKeys) {
        syncCrossProjectScopeInTx(db, gKey, params.now);
      }

      if ((createdCount > 0 || updatedCount > 0) && params.recordEventFn && params.actor) {
        params.recordEventFn({
          project_id: params.projectId,
          actor_role: params.actor.role,
          actor_name: params.actor.name,
          actor_user_id: params.actor.user_id,
          event_type: 'skill_distillation_scanned',
          payload: {
            created_count: createdCount,
            updated_count: updatedCount,
            suppressed_count: suppressedCount,
            detected_count: qualified.length,
          },
          created_at: params.now,
        });
      }
    }
  };

  if (parsed.dry_run) {
    processCandidates();
  } else {
    withImmediateTransaction(db, processCandidates);
  }

  const currentCandidates = listSkillDistillationCandidatesQuery(db, params.projectId, {
    status: 'pending',
    limit: 50,
    offset: 0,
  }).candidates;

  const elapsedMs = Number((performance.now() - t0).toFixed(2));

  return {
    project_id: params.projectId,
    dry_run: parsed.dry_run,
    window_tasks: parsed.window_tasks,
    window_days: parsed.window_days,
    scanned_tasks_count: seenTasks.size,
    scanned_proposals_count: scannedProposalsCount,
    elapsed_ms: elapsedMs,
    detected_count: qualified.length,
    created_count: createdCount,
    updated_count: updatedCount,
    suppressed_count: suppressedCount,
    patterns: previews,
    candidates: currentCandidates,
  };
}

// --- AC-3 Hard-Locked Skill Distillation Ticket Template Builder ---

export function buildSkillDistillationTicketTemplate(params: {
  candidate: SkillDistillationCandidateDTO;
  projectName: string;
  targetSkillHint: string;
  titleOverride?: string;
  reviewNote?: string | null;
}): {
  title: string;
  description: string;
  acceptance_criteria: AcceptanceCriterion[];
} {
  const { candidate, projectName, targetSkillHint, titleOverride, reviewNote } = params;
  const skillDir = `.agents/skills/${targetSkillHint}/SKILL.md`;
  const isGlobalCandidate = candidate.recommended_scope === 'global_candidate';
  const taskKeysText =
    candidate.source_task_keys.length > 0 ? candidate.source_task_keys.join(', ') : '无';

  const title = (
    titleOverride?.trim() ||
    `[Skill 提炼] 沉淀项目级薄 Skill (${targetSkillHint}) 与通用参数化积木`
  ).slice(0, 200);

  const lines: string[] = [
    `## 背景与自动嗅探证据（项目：${projectName}）`,
    `- **候选 ID**：\`${candidate.id}\``,
    `- **信号类型**：\`${candidate.signal_type}\``,
    `- **归一化模式键**：\`${candidate.pattern_key}\``,
    `- **模式摘要**：${candidate.pattern_summary}`,
    `- **命中任务单号**：${taskKeysText}（共 ${candidate.hit_count} 次命中）`,
    `- **建议目标 Skill**：\`${skillDir}\``,
    `- **推荐作用域**：\`${candidate.recommended_scope}\`${
      isGlobalCandidate
        ? `（跨项目命中：${candidate.matched_project_ids.join(', ')}）`
        : '（默认锁定项目级，严禁污染全局 Skill 目录）'
    }`,
  ];

  if (candidate.repeated_paths.length > 0) {
    lines.push('', '### 命中的重复脚本 / 工具路径');
    for (const p of candidate.repeated_paths) {
      lines.push(`- \`${p}\``);
    }
  }

  if (candidate.repeated_commands.length > 0) {
    lines.push('', '### 命中的重复命令 / 踩坑重试链路');
    for (const cmd of candidate.repeated_commands) {
      lines.push(`- \`${cmd}\``);
    }
  }

  if (candidate.evidence_snippets.length > 0) {
    lines.push('', '### 关联上下文摘录');
    for (const snip of candidate.evidence_snippets.slice(0, 6)) {
      lines.push(`- ${snip}`);
    }
  }

  lines.push(
    '',
    '## 作用域与防膨胀硬约束（依据 global-auto-skill-distillation-policy）',
    `1. **项目级薄 Skill（<= 200 行）**：默认落盘至目标仓 \`${skillDir}\` 并在仓库根 \`AGENTS.md\` 建立索引；正文仅放精简场景决策树、一键命令、参数模板与实战避坑清单，严格控制在 **<= 200 行**。`,
    '2. **参数化通用积木抽离**：实际可执行逻辑沉淀在目标仓 `tools/` 或 `scripts/` 的通用参数化 CLI / 声明式脚本积木中，**严禁**把一次性单号脚本塞进 `SKILL.md`。',
    '3. **合并优先于新建**：先扫描目标仓已有 Skill 与 CLI/脚本积木，**合并/扩展已有 Skill 与 CLI 积木优先于新建碎片 Skill**，防止碎片 Skill 泛滥。',
    '4. **严禁默认扩散至全局目录**：单项目专属流程**严禁**写入全局 `~/.gemini/skills` 或 `~/.codex/skills`，避免跨项目 Token 膨胀。',
  );

  if (isGlobalCandidate) {
    lines.push(
      `5. **跨项目全局候选提示**：同类模式已在 >= 2 个项目（${candidate.matched_project_ids.join(', ')}）命中，可供审慎评估是否具备跨项目通用性以另案晋升全局 Skill；本单默认仍以项目级薄 Skill + 参数化积木落盘。`,
    );
  }

  if (reviewNote && reviewNote.trim()) {
    lines.push('', `### 审批补充说明`, reviewNote.trim());
  }

  const acceptanceCriteria: AcceptanceCriterion[] = [
    {
      id: 'AC-1',
      text: `落盘项目级薄 Skill：在目标仓 ${skillDir} 新增或更新项目级 Skill（正文严格 <= 200 行）并在仓库根 AGENTS.md 索引；严禁默认将单项目流程写入全局 ~/.gemini/skills 或 ~/.codex/skills。`,
    },
    {
      id: 'AC-2',
      text: '抽离通用参数化积木：将本次命中的重复逻辑沉淀到目标仓 tools/ 或 scripts/ 下的通用参数化 CLI / 声明式脚本积木中，禁止将一次性单号脚本直接塞进 Skill 正文。',
    },
    {
      id: 'AC-3',
      text: '合并优先于碎片新建：先检查目标仓已有 Skill 与 CLI 积木，合并/扩展已有 Skill 与 CLI 积木优先于新建碎片 Skill，并在交卷说明中给出合并或新建的明确理由。',
    },
    {
      id: 'AC-4',
      text: `端到端复验与行数校验：使用新抽离的通用积木复验关联模式（来源单号：${taskKeysText}），在报告中提供命令实测证据及 SKILL.md <= 200 行的实测行数。`,
    },
  ];

  if (isGlobalCandidate) {
    acceptanceCriteria.push({
      id: 'AC-5',
      text: `跨项目晋升评估：同类模式已跨项目命中（${candidate.matched_project_ids.join(', ')}），在交卷说明中审慎评估是否值得晋升全局 Skill（默认保持项目级落盘，切勿未经评估直接写入全局目录）。`,
    });
  }

  return {
    title,
    description: lines.join('\n'),
    acceptance_criteria: acceptanceCriteria,
  };
}

// --- Review & Atomic Auto-Ticket Creation (409 Anti-Duplicate) ---

export function reviewSkillDistillationCandidateInTx(
  db: Db,
  params: {
    candidateId: string;
    expectedProjectId?: string;
    input: unknown;
    actor: AuthActor;
    now: string;
    assertProjectAccessFn: (actor: AuthActor, projectId: string) => void;
    assertNoSecretsFn: (payload: unknown, label: string) => void;
    toTaskDTOFn: (row: Row) => TaskDTO;
    recordEventFn: (event: {
      project_id: string;
      task_id?: string | null;
      task_key?: string | null;
      actor_role: string;
      actor_name: string;
      actor_user_id?: string | null;
      event_type: string;
      payload: Record<string, unknown>;
      created_at: string;
    }) => void;
  },
): {
  candidate: SkillDistillationCandidateDTO;
  created_task: TaskDTO | null;
} {
  const parsed = ReviewSkillDistillationCandidateSchema.safeParse(params.input);
  if (!parsed.success) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid skill distillation review payload', {
      issues: parsed.error.issues,
    });
  }
  const data = parsed.data;
  params.assertNoSecretsFn(data, 'skill distillation review');

  const reviewNoteSan = data.review_note
    ? sanitizeText(data.review_note, 2000)
    : { text: null as string | null, reasons: [] as RedactionReason[] };

  const cooldownUntil = new Date(
    Date.parse(params.now) +
      (data.cooldown_days ?? SKILL_DISTILLATION_DEFAULT_COOLDOWN_DAYS) * MS_PER_DAY,
  ).toISOString();

  return withImmediateTransaction(db, () => {
    const row = db
      .prepare('SELECT * FROM skill_distillation_candidates WHERE id = ?')
      .get(params.candidateId) as Row | undefined;
    if (!row) {
      throw new HttpError(
        404,
        'SKILL_CANDIDATE_NOT_FOUND',
        `Skill distillation candidate "${params.candidateId}" not found`,
      );
    }

    const projectId = String(row.project_id);
    if (params.expectedProjectId && projectId !== params.expectedProjectId) {
      throw new HttpError(
        404,
        'SKILL_CANDIDATE_NOT_FOUND',
        `Skill distillation candidate "${params.candidateId}" not found in project "${params.expectedProjectId}"`,
      );
    }
    params.assertProjectAccessFn(params.actor, projectId);

    const candidate = toSkillDistillationCandidateDTO(row);

    // Hard 409 anti-duplicate check: once linked to a task or approved, never create another ticket
    if (candidate.linked_task_key || candidate.status === 'approved') {
      throw new HttpError(
        409,
        'SKILL_CANDIDATE_ALREADY_APPROVED',
        `Skill distillation candidate "${candidate.id}" is already approved and linked to task "${candidate.linked_task_key ?? 'unknown'}"`,
        {
          candidate_id: candidate.id,
          linked_task_key: candidate.linked_task_key,
          linked_task_id: candidate.linked_task_id,
          status: candidate.status,
        },
      );
    }

    const mergedReasons = mergeRedactionReasons(
      candidate.redaction_reasons,
      reviewNoteSan.reasons,
    );

    if (data.decision === 'reject' || data.decision === 'ignore') {
      const nextStatus: SkillDistillationStatus =
        data.decision === 'reject' ? 'rejected' : 'ignored';
      db.prepare(
        `UPDATE skill_distillation_candidates SET
          status = ?,
          cooldown_until = ?,
          cooldown_task_count = ?,
          reviewed_by_role = ?,
          reviewed_by_name = ?,
          reviewed_by_user_id = ?,
          reviewed_at = ?,
          review_note = ?,
          redaction_reasons_json = ?,
          updated_at = ?
         WHERE id = ?`,
      ).run(
        nextStatus,
        cooldownUntil,
        candidate.source_task_keys.length,
        params.actor.role,
        params.actor.name,
        params.actor.user_id,
        params.now,
        reviewNoteSan.text,
        JSON.stringify(mergedReasons),
        params.now,
        candidate.id,
      );

      params.recordEventFn({
        project_id: projectId,
        actor_role: params.actor.role,
        actor_name: params.actor.name,
        actor_user_id: params.actor.user_id,
        event_type:
          nextStatus === 'rejected'
            ? 'skill_distillation_rejected'
            : 'skill_distillation_ignored',
        payload: {
          candidate_id: candidate.id,
          pattern_key: candidate.pattern_key,
          cooldown_until: cooldownUntil,
          review_note: reviewNoteSan.text,
        },
        created_at: params.now,
      });

      const updatedRow = db
        .prepare('SELECT * FROM skill_distillation_candidates WHERE id = ?')
        .get(candidate.id) as Row;
      return {
        candidate: toSkillDistillationCandidateDTO(updatedRow),
        created_task: null,
      };
    }

    // decision === 'approve'
    if (candidate.status !== 'pending') {
      throw new HttpError(
        409,
        'SKILL_CANDIDATE_NOT_PENDING',
        `Skill distillation candidate "${candidate.id}" is in status "${candidate.status}" and cannot be approved`,
        {
          candidate_id: candidate.id,
          status: candidate.status,
          cooldown_until: candidate.cooldown_until,
        },
      );
    }

    const projRow = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId) as
      | Row
      | undefined;
    if (!projRow) {
      throw new HttpError(404, 'PROJECT_NOT_FOUND', `Project "${projectId}" not found`);
    }

    const effectiveSkillHint =
      data.target_skill_hint ??
      sanitizeSkillSlug(candidate.target_skill_hint || candidate.pattern_key, 'project-skill-helper');
    const template = buildSkillDistillationTicketTemplate({
      candidate,
      projectName: String(projRow.name ?? projectId),
      targetSkillHint: effectiveSkillHint,
      titleOverride: data.title,
      reviewNote: reviewNoteSan.text,
    });

    params.assertNoSecretsFn(template, 'skill distillation ticket');

    const seq = Number(projRow.next_task_seq);
    const taskKey = `${String(projRow.key_prefix)}-${seq}`;
    const taskId = crypto.randomUUID();
    const projectRepos = parseJson<Array<{ name?: string }>>(projRow.repos_json, [])
      .map((r) => (typeof r?.name === 'string' ? r.name.trim() : ''))
      .filter(Boolean);
    const targetRepos =
      data.target_repos && data.target_repos.length > 0
        ? data.target_repos
        : projectRepos.slice(0, 1);
    const priority = data.priority ?? 1;
    const autoDispatch = data.auto_dispatch ?? true;
    const relatedTo = candidate.source_task_keys.slice(0, 10);

    db.prepare(
      `INSERT INTO tasks (
        id, key, project_id, seq, title, description, type, priority, status,
        auto_dispatch, human_verification, acceptance_criteria_json, measurements_spec_json,
        required_capabilities_json, target_repos_json, blocked_by_json, related_to_json,
        max_retries, created_by_user_id, created_by_name, reporter_user_id, reporter_name,
        recurrence_count, source_links_json, duplicate_submission_ids_json,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'improvement', ?, 'ready', ?, 'none', ?, '[]', '[]', ?, '[]', ?, NULL, ?, ?, ?, ?, 1, '[]', '[]', ?, ?)`,
    ).run(
      taskId,
      taskKey,
      projectId,
      seq,
      template.title,
      template.description,
      priority,
      boolToInt(autoDispatch),
      JSON.stringify(template.acceptance_criteria),
      JSON.stringify(targetRepos),
      JSON.stringify(relatedTo),
      params.actor.user_id,
      params.actor.display_name ?? params.actor.name,
      params.actor.user_id,
      params.actor.display_name ?? params.actor.name,
      params.now,
      params.now,
    );

    db.prepare('UPDATE projects SET next_task_seq = ?, updated_at = ? WHERE id = ?').run(
      seq + 1,
      params.now,
      projectId,
    );

    db.prepare(
      `UPDATE skill_distillation_candidates SET
        status = 'approved',
        target_skill_hint = ?,
        linked_task_key = ?,
        linked_task_id = ?,
        cooldown_until = ?,
        cooldown_task_count = ?,
        reviewed_by_role = ?,
        reviewed_by_name = ?,
        reviewed_by_user_id = ?,
        reviewed_at = ?,
        review_note = ?,
        redaction_reasons_json = ?,
        updated_at = ?
       WHERE id = ?`,
    ).run(
      effectiveSkillHint,
      taskKey,
      taskId,
      cooldownUntil,
      candidate.source_task_keys.length,
      params.actor.role,
      params.actor.name,
      params.actor.user_id,
      params.now,
      reviewNoteSan.text,
      JSON.stringify(mergedReasons),
      params.now,
      candidate.id,
    );

    params.recordEventFn({
      project_id: projectId,
      task_id: taskId,
      task_key: taskKey,
      actor_role: params.actor.role,
      actor_name: params.actor.name,
      actor_user_id: params.actor.user_id,
      event_type: 'task_created',
      payload: {
        title: template.title,
        type: 'improvement',
        status: 'ready',
        priority,
        source_skill_candidate_id: candidate.id,
        pattern_key: candidate.pattern_key,
      },
      created_at: params.now,
    });

    params.recordEventFn({
      project_id: projectId,
      task_id: taskId,
      task_key: taskKey,
      actor_role: params.actor.role,
      actor_name: params.actor.name,
      actor_user_id: params.actor.user_id,
      event_type: 'skill_distillation_approved',
      payload: {
        candidate_id: candidate.id,
        pattern_key: candidate.pattern_key,
        linked_task_key: taskKey,
        recommended_scope: candidate.recommended_scope,
        target_skill_hint: effectiveSkillHint,
      },
      created_at: params.now,
    });

    const updatedCandidateRow = db
      .prepare('SELECT * FROM skill_distillation_candidates WHERE id = ?')
      .get(candidate.id) as Row;
    const createdTaskRow = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as Row;

    return {
      candidate: toSkillDistillationCandidateDTO(updatedCandidateRow),
      created_task: params.toTaskDTOFn(createdTaskRow),
    };
  });
}
