import {
  ANALYTICS_AUDIT_DECISIONS,
  AnalyticsAuditDecisionSchema,
  AnalyticsOverviewQuerySchema,
  normalizeAnalyticsHostName,
  normalizeAnalyticsModelName,
  type AnalyticsAuditDecision,
  type AnalyticsHostRowDTO,
  type AnalyticsModelRowDTO,
  type AnalyticsOverviewDTO,
  type AnalyticsProjectRefDTO,
  type AnalyticsRange,
  type AnalyticsReworkTaskRowDTO,
  type TaskStatus,
  type TaskType,
} from '@agent-pm/shared';
import { assertProjectAccess, assertRole, hasProjectAccess, type AuthActor } from './auth.js';
import { parseJson, type Db } from './db.js';
import { HttpError } from './errors.js';

const ACTIVE_RUN_STATUSES = new Set(['claimed', 'coding', 'building', 'testing']);
const DAY_MS = 24 * 60 * 60 * 1000;
const REWORK_LEADERBOARD_LIMIT = 50;

interface ProjectRow {
  id: string;
  key_prefix: string;
  name: string;
}

interface RunAnalyticsRow {
  run_id: string;
  task_id: string;
  project_id: string;
  attempt: number;
  host: string | null;
  model: string | null;
  status: string;
  started_at: string;
  submitted_at: string | null;
  latest_verdict_json: string | null;
}

interface AuditRow {
  verdict_json: string;
}

interface ReworkTaskRow {
  task_id: string;
  task_key: string;
  title: string;
  type: TaskType;
  status: TaskStatus;
  project_id: string;
  project_name: string;
  project_key_prefix: string;
  retry_count: number;
  effective_max_retries: number;
  updated_at: string;
  latest_verdict_json: string | null;
  latest_audit_at: string | null;
}

interface ParsedVerdictSnippet {
  decision: AnalyticsAuditDecision | null;
  summary: string | null;
}

function parseVerdictSnippet(rawJson: string | null | undefined): ParsedVerdictSnippet {
  if (!rawJson) return { decision: null, summary: null };
  const parsed = parseJson<Record<string, unknown> | null>(rawJson, null);
  if (!parsed || typeof parsed !== 'object') {
    return { decision: null, summary: null };
  }
  const decisionCheck = AnalyticsAuditDecisionSchema.safeParse(parsed.decision);
  const decision = decisionCheck.success ? decisionCheck.data : null;
  const summary =
    typeof parsed.summary === 'string' && parsed.summary.trim().length > 0
      ? parsed.summary.trim()
      : null;
  return { decision, summary };
}

function computeDurationMs(
  startedAt: string | null | undefined,
  submittedAt: string | null | undefined,
): number | null {
  if (!startedAt || !submittedAt) return null;
  const startMs = Date.parse(startedAt);
  const endMs = Date.parse(submittedAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return null;
  const diff = endMs - startMs;
  if (!Number.isFinite(diff) || diff < 0) return null;
  return diff;
}

function safeRate(numerator: number, denominator: number): number | null {
  if (
    !Number.isFinite(numerator) ||
    !Number.isFinite(denominator) ||
    denominator <= 0
  ) {
    return null;
  }
  const ratio = numerator / denominator;
  if (!Number.isFinite(ratio)) return null;
  return Math.round(ratio * 10000) / 10000;
}

function safeShare(part: number, total: number): number {
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0) {
    return 0;
  }
  const ratio = part / total;
  if (!Number.isFinite(ratio)) return 0;
  return Math.round(ratio * 10000) / 10000;
}

function safeAvgMs(sumMs: number, count: number): number | null {
  if (!Number.isFinite(sumMs) || !Number.isFinite(count) || count <= 0) {
    return null;
  }
  const avg = sumMs / count;
  if (!Number.isFinite(avg) || avg < 0) return null;
  return Math.round(avg);
}

function computeWindowSince(range: AnalyticsRange, nowMs: number): string | null {
  if (range === '7d') {
    return new Date(nowMs - 7 * DAY_MS).toISOString();
  }
  if (range === '30d') {
    return new Date(nowMs - 30 * DAY_MS).toISOString();
  }
  return null;
}

function cleanOptionalQuery(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Read-only SQL aggregation service for the Efficiency & Cost Analytics dashboard (APM-52).
 * Zero new tables, zero schema migrations, zero model token cost.
 */
export class AnalyticsService {
  constructor(private readonly db: Db) {}

  getOverview(
    rawQuery: {
      range?: string;
      scope?: string;
      project_id?: string;
      type?: string;
    },
    actor: AuthActor,
    options?: { nowMs?: number },
  ): AnalyticsOverviewDTO {
    // Strict RBAC: worker is always forbidden; admin/orchestrator/member allowed within authorized projects
    assertRole(
      actor,
      ['admin', 'orchestrator', 'member'],
      'Worker role is not permitted to access analytics',
    );

    const parsed = AnalyticsOverviewQuerySchema.safeParse({
      range: cleanOptionalQuery(rawQuery.range),
      scope: cleanOptionalQuery(rawQuery.scope),
      project_id: cleanOptionalQuery(rawQuery.project_id),
      type: cleanOptionalQuery(rawQuery.type),
    });

    if (!parsed.success) {
      throw new HttpError(
        400,
        'VALIDATION_ERROR',
        'Invalid analytics query parameters',
        { issues: parsed.error.issues },
      );
    }

    const query = parsed.data;

    // If a specific project_id is supplied, always enforce project scope first to prevent cross-project probing.
    if (query.project_id) {
      assertProjectAccess(actor, query.project_id);
    }

    const allProjectRows = this.db
      .prepare('SELECT id, key_prefix, name FROM projects ORDER BY created_at ASC')
      .all() as unknown as ProjectRow[];

    const authorizedProjects: AnalyticsProjectRefDTO[] = allProjectRows
      .filter((p) => hasProjectAccess(actor, p.id))
      .map((p) => ({
        id: p.id,
        key_prefix: p.key_prefix,
        name: p.name,
      }));

    const nowMs = options?.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const sinceIso = computeWindowSince(query.range, nowMs);

    let effectiveProjectId: string | null = null;
    let targetProjectIds: string[] = [];

    if (query.scope === 'project') {
      if (query.project_id) {
        const matched = authorizedProjects.find((p) => p.id === query.project_id);
        if (!matched) {
          throw new HttpError(
            404,
            'PROJECT_NOT_FOUND',
            `Project "${query.project_id}" not found`,
          );
        }
        effectiveProjectId = matched.id;
        targetProjectIds = [matched.id];
      } else if (authorizedProjects.length > 0) {
        effectiveProjectId = authorizedProjects[0].id;
        targetProjectIds = [authorizedProjects[0].id];
      } else {
        effectiveProjectId = null;
        targetProjectIds = [];
      }
    } else {
      // scope === 'all_authorized'
      effectiveProjectId = null;
      targetProjectIds = authorizedProjects.map((p) => p.id);
    }

    // Empty database or actor with no authorized projects: return zero-safe empty payload
    if (targetProjectIds.length === 0) {
      return {
        generated_at: nowIso,
        filters: {
          range: query.range,
          scope: query.scope,
          project_id: effectiveProjectId,
          type: query.type,
        },
        window: {
          since: sinceIso,
          until: nowIso,
        },
        authorized_projects: authorizedProjects,
        kpi: {
          total_runs: 0,
          first_pass_runs: 0,
          first_attempt_audited_runs: 0,
          first_pass_rate: null,
          retry_tasks_count: 0,
          circuit_broken_tasks_count: 0,
          avg_run_duration_ms: null,
          duration_sample_count: 0,
          active_runs_count: 0,
        },
        models: [],
        hosts: [],
        audit_distribution: {
          total_audits: 0,
          items: ANALYTICS_AUDIT_DECISIONS.map((decision) => ({
            decision,
            count: 0,
            share: 0,
          })),
        },
        rework_leaderboard: [],
      };
    }

    const projectPlaceholders = targetProjectIds.map(() => '?').join(', ');
    const runWhereParts: string[] = [`r.project_id IN (${projectPlaceholders})`];
    const runParams: (string | number)[] = [...targetProjectIds];

    if (query.type !== 'all') {
      runWhereParts.push('t.type = ?');
      runParams.push(query.type);
    }
    if (sinceIso) {
      runWhereParts.push('r.started_at >= ?');
      runParams.push(sinceIso);
    }
    const runWhereSql = runWhereParts.join(' AND ');

    // 1. Read-only query over agent_runs + latest audit verdict per run
    const runRows = this.db
      .prepare(
        `SELECT
           r.id AS run_id,
           r.task_id AS task_id,
           r.project_id AS project_id,
           r.attempt AS attempt,
           r.host AS host,
           r.model AS model,
           r.status AS status,
           r.started_at AS started_at,
           r.submitted_at AS submitted_at,
           (
             SELECT av.verdict_json
             FROM audit_verdicts av
             WHERE av.run_id = r.id
             ORDER BY av.created_at DESC, av.rowid DESC
             LIMIT 1
           ) AS latest_verdict_json
         FROM agent_runs r
         JOIN tasks t ON t.id = r.task_id
         WHERE ${runWhereSql}`,
      )
      .all(...runParams) as unknown as RunAnalyticsRow[];

    // 2. Read-only query over audit_verdicts for full audit decision distribution
    const auditRows = this.db
      .prepare(
        `SELECT av.verdict_json AS verdict_json
         FROM audit_verdicts av
         JOIN agent_runs r ON r.id = av.run_id
         JOIN tasks t ON t.id = r.task_id
         WHERE ${runWhereSql}`,
      )
      .all(...runParams) as unknown as AuditRow[];

    // 3. Read-only query over tasks with retry_count >= 1 (rework & circuit-breaker counts + leaderboard)
    const reworkWhereParts: string[] = [
      `t.project_id IN (${projectPlaceholders})`,
      't.retry_count >= 1',
    ];
    const reworkParams: (string | number)[] = [...targetProjectIds];

    if (query.type !== 'all') {
      reworkWhereParts.push('t.type = ?');
      reworkParams.push(query.type);
    }
    if (sinceIso) {
      reworkWhereParts.push(
        '(t.updated_at >= ? OR EXISTS (SELECT 1 FROM agent_runs r2 WHERE r2.task_id = t.id AND r2.started_at >= ?))',
      );
      reworkParams.push(sinceIso, sinceIso);
    }

    const reworkRows = this.db
      .prepare(
        `SELECT
           t.id AS task_id,
           t.key AS task_key,
           t.title AS title,
           t.type AS type,
           t.status AS status,
           t.project_id AS project_id,
           p.name AS project_name,
           p.key_prefix AS project_key_prefix,
           t.retry_count AS retry_count,
           COALESCE(t.max_retries, p.max_retries) AS effective_max_retries,
           t.updated_at AS updated_at,
           (
             SELECT av.verdict_json
             FROM audit_verdicts av
             WHERE av.task_id = t.id
             ORDER BY av.created_at DESC, av.rowid DESC
             LIMIT 1
           ) AS latest_verdict_json,
           (
             SELECT av.created_at
             FROM audit_verdicts av
             WHERE av.task_id = t.id
             ORDER BY av.created_at DESC, av.rowid DESC
             LIMIT 1
           ) AS latest_audit_at
         FROM tasks t
         JOIN projects p ON p.id = t.project_id
         WHERE ${reworkWhereParts.join(' AND ')}
         ORDER BY t.retry_count DESC, t.updated_at DESC, t.key ASC`,
      )
      .all(...reworkParams) as unknown as ReworkTaskRow[];

    // Aggregate KPI, Model comparison, Host throughput in a single linear pass
    let totalRuns = 0;
    let firstPassRuns = 0;
    let firstAttemptAuditedRuns = 0;
    let durationSumMs = 0;
    let durationSampleCount = 0;
    let totalActiveRuns = 0;

    interface ModelAcc {
      model: string;
      rawAliases: Set<string>;
      totalRuns: number;
      firstPassRuns: number;
      firstAttemptAuditedRuns: number;
      durationSumMs: number;
      durationSampleCount: number;
      auditedRuns: number;
      retryCount: number;
      rejectFabricationCount: number;
      blockCount: number;
      activeRunsCount: number;
    }

    interface HostAcc {
      host: string;
      totalRuns: number;
      activeRunsCount: number;
      durationSumMs: number;
      durationSampleCount: number;
    }

    const modelMap = new Map<string, ModelAcc>();
    const hostMap = new Map<string, HostAcc>();

    for (const row of runRows) {
      totalRuns += 1;
      const attempt = Number(row.attempt);
      const isActive = ACTIVE_RUN_STATUSES.has(String(row.status));
      if (isActive) totalActiveRuns += 1;

      const durationMs = computeDurationMs(row.started_at, row.submitted_at);
      if (durationMs !== null) {
        durationSumMs += durationMs;
        durationSampleCount += 1;
      }

      const { decision } = parseVerdictSnippet(row.latest_verdict_json);

      // Strict first-pass definition: ONLY attempt === 1 with decision === 'pass'.
      // Retried runs (attempt >= 2) passing later NEVER count as first-pass!
      const isFirstAttemptAudited = attempt === 1 && decision !== null;
      const isFirstPass = attempt === 1 && decision === 'pass';

      if (isFirstAttemptAudited) {
        firstAttemptAuditedRuns += 1;
      }
      if (isFirstPass) {
        firstPassRuns += 1;
      }

      // Model bucket
      const canonicalModel = normalizeAnalyticsModelName(row.model);
      let mAcc = modelMap.get(canonicalModel);
      if (!mAcc) {
        mAcc = {
          model: canonicalModel,
          rawAliases: new Set<string>(),
          totalRuns: 0,
          firstPassRuns: 0,
          firstAttemptAuditedRuns: 0,
          durationSumMs: 0,
          durationSampleCount: 0,
          auditedRuns: 0,
          retryCount: 0,
          rejectFabricationCount: 0,
          blockCount: 0,
          activeRunsCount: 0,
        };
        modelMap.set(canonicalModel, mAcc);
      }
      if (typeof row.model === 'string' && row.model.trim().length > 0) {
        mAcc.rawAliases.add(row.model.trim());
      }
      mAcc.totalRuns += 1;
      if (isActive) mAcc.activeRunsCount += 1;
      if (durationMs !== null) {
        mAcc.durationSumMs += durationMs;
        mAcc.durationSampleCount += 1;
      }
      if (isFirstAttemptAudited) mAcc.firstAttemptAuditedRuns += 1;
      if (isFirstPass) mAcc.firstPassRuns += 1;
      if (decision !== null) {
        mAcc.auditedRuns += 1;
        if (decision === 'retry') mAcc.retryCount += 1;
        if (decision === 'reject_fabrication') mAcc.rejectFabricationCount += 1;
        if (decision === 'block') mAcc.blockCount += 1;
      }

      // Host bucket
      const canonicalHost = normalizeAnalyticsHostName(row.host);
      let hAcc = hostMap.get(canonicalHost);
      if (!hAcc) {
        hAcc = {
          host: canonicalHost,
          totalRuns: 0,
          activeRunsCount: 0,
          durationSumMs: 0,
          durationSampleCount: 0,
        };
        hostMap.set(canonicalHost, hAcc);
      }
      hAcc.totalRuns += 1;
      if (isActive) hAcc.activeRunsCount += 1;
      if (durationMs !== null) {
        hAcc.durationSumMs += durationMs;
        hAcc.durationSampleCount += 1;
      }
    }

    const models: AnalyticsModelRowDTO[] = Array.from(modelMap.values())
      .map((m) => ({
        model: m.model,
        raw_aliases: Array.from(m.rawAliases).sort((a, b) => a.localeCompare(b)),
        total_runs: m.totalRuns,
        first_pass_runs: m.firstPassRuns,
        first_attempt_audited_runs: m.firstAttemptAuditedRuns,
        first_pass_rate: safeRate(m.firstPassRuns, m.firstAttemptAuditedRuns),
        avg_duration_ms: safeAvgMs(m.durationSumMs, m.durationSampleCount),
        duration_sample_count: m.durationSampleCount,
        audited_runs: m.auditedRuns,
        retry_count: m.retryCount,
        retry_rate: safeRate(m.retryCount, m.auditedRuns),
        reject_fabrication_count: m.rejectFabricationCount,
        block_count: m.blockCount,
        active_runs_count: m.activeRunsCount,
      }))
      .sort((a, b) => {
        if (b.total_runs !== a.total_runs) return b.total_runs - a.total_runs;
        return a.model.localeCompare(b.model);
      });

    const hosts: AnalyticsHostRowDTO[] = Array.from(hostMap.values())
      .map((h) => ({
        host: h.host,
        total_runs: h.totalRuns,
        share: safeShare(h.totalRuns, totalRuns),
        active_runs_count: h.activeRunsCount,
        avg_duration_ms: safeAvgMs(h.durationSumMs, h.durationSampleCount),
      }))
      .sort((a, b) => {
        if (b.total_runs !== a.total_runs) return b.total_runs - a.total_runs;
        return a.host.localeCompare(b.host);
      });

    // Audit decision distribution across all 4 enum decisions
    const decisionCounts: Record<AnalyticsAuditDecision, number> = {
      pass: 0,
      retry: 0,
      reject_fabrication: 0,
      block: 0,
    };
    let totalAudits = 0;
    for (const aRow of auditRows) {
      const { decision } = parseVerdictSnippet(aRow.verdict_json);
      if (decision) {
        decisionCounts[decision] += 1;
        totalAudits += 1;
      }
    }

    const auditDistributionItems = ANALYTICS_AUDIT_DECISIONS.map((decision) => ({
      decision,
      count: decisionCounts[decision],
      share: safeShare(decisionCounts[decision], totalAudits),
    }));

    // Rework & circuit-breaker counts + top leaderboard
    const retryTasksCount = reworkRows.length;
    let circuitBrokenTasksCount = 0;
    for (const r of reworkRows) {
      if (Number(r.retry_count) >= 2) {
        circuitBrokenTasksCount += 1;
      }
    }

    const reworkLeaderboard: AnalyticsReworkTaskRowDTO[] = reworkRows
      .slice(0, REWORK_LEADERBOARD_LIMIT)
      .map((r) => {
        const retryCount = Number(r.retry_count);
        const maxRetries = Number(r.effective_max_retries);
        const latestVerdict = parseVerdictSnippet(r.latest_verdict_json);
        return {
          task_id: r.task_id,
          task_key: r.task_key,
          title: r.title,
          type: r.type,
          status: r.status,
          project_id: r.project_id,
          project_name: r.project_name,
          project_key_prefix: r.project_key_prefix,
          retry_count: retryCount,
          max_retries: maxRetries,
          is_circuit_broken: retryCount >= 2,
          latest_audit_decision: latestVerdict.decision,
          latest_audit_summary: latestVerdict.summary,
          latest_audit_at: r.latest_audit_at,
          updated_at: r.updated_at,
        };
      });

    return {
      generated_at: nowIso,
      filters: {
        range: query.range,
        scope: query.scope,
        project_id: effectiveProjectId,
        type: query.type,
      },
      window: {
        since: sinceIso,
        until: nowIso,
      },
      authorized_projects: authorizedProjects,
      kpi: {
        total_runs: totalRuns,
        first_pass_runs: firstPassRuns,
        first_attempt_audited_runs: firstAttemptAuditedRuns,
        first_pass_rate: safeRate(firstPassRuns, firstAttemptAuditedRuns),
        retry_tasks_count: retryTasksCount,
        circuit_broken_tasks_count: circuitBrokenTasksCount,
        avg_run_duration_ms: safeAvgMs(durationSumMs, durationSampleCount),
        duration_sample_count: durationSampleCount,
        active_runs_count: totalActiveRuns,
      },
      models,
      hosts,
      audit_distribution: {
        total_audits: totalAudits,
        items: auditDistributionItems,
      },
      rework_leaderboard: reworkLeaderboard,
    };
  }
}
