import type {
  AndonRecordDTO,
  AndonScope,
  AndonStatusDTO,
  SnapshotAndonDTO,
} from '@agent-pm/shared';
import { intToBool, type Db } from './db.js';
import { HttpError } from './errors.js';

type Row = Record<string, unknown>;

export const GLOBAL_ANDON_SCOPE_KEY = 'global';

export function andonScopeKey(scope: AndonScope, projectId: string | null): string {
  return scope === 'global' ? GLOBAL_ANDON_SCOPE_KEY : `project:${projectId}`;
}

export function emptyAndonRecord(scope: AndonScope, projectId: string | null): AndonRecordDTO {
  return {
    scope,
    project_id: scope === 'project' ? projectId : null,
    active: false,
    reason: null,
    raised_by: null,
    raised_at: null,
    cleared_at: null,
    cleared_by: null,
    source_run_id: null,
    updated_at: null,
  };
}

export function rowToAndonRecord(row: Row): AndonRecordDTO {
  const scope = String(row.scope) as AndonScope;
  return {
    scope,
    project_id:
      row.project_id === null || row.project_id === undefined ? null : String(row.project_id),
    active: intToBool(row.active),
    reason: row.reason === null || row.reason === undefined ? null : String(row.reason),
    raised_by:
      row.raised_by === null || row.raised_by === undefined ? null : String(row.raised_by),
    raised_at:
      row.raised_at === null || row.raised_at === undefined ? null : String(row.raised_at),
    cleared_at:
      row.cleared_at === null || row.cleared_at === undefined ? null : String(row.cleared_at),
    cleared_by:
      row.cleared_by === null || row.cleared_by === undefined ? null : String(row.cleared_by),
    source_run_id:
      row.source_run_id === null || row.source_run_id === undefined
        ? null
        : String(row.source_run_id),
    updated_at:
      row.updated_at === null || row.updated_at === undefined ? null : String(row.updated_at),
  };
}

export function getGlobalAndonRecord(db: Db): AndonRecordDTO {
  const row = db
    .prepare('SELECT * FROM andon_states WHERE scope_key = ?')
    .get(GLOBAL_ANDON_SCOPE_KEY) as Row | undefined;
  return row ? rowToAndonRecord(row) : emptyAndonRecord('global', null);
}

export function getProjectAndonRecord(db: Db, projectId: string): AndonRecordDTO {
  const row = db
    .prepare('SELECT * FROM andon_states WHERE scope_key = ?')
    .get(andonScopeKey('project', projectId)) as Row | undefined;
  return row ? rowToAndonRecord(row) : emptyAndonRecord('project', projectId);
}

/**
 * Returns the active blocking Andon record for a project (global takes precedence if both active),
 * or null if neither global nor project Andon is active.
 */
export function getEffectiveBlockingAndon(db: Db, projectId: string): AndonRecordDTO | null {
  const globalRecord = getGlobalAndonRecord(db);
  if (globalRecord.active) {
    return globalRecord;
  }
  const projectRecord = getProjectAndonRecord(db, projectId);
  if (projectRecord.active) {
    return projectRecord;
  }
  return null;
}

/**
 * Hard scheduling gate: rejects new task/test claims with 409 ANDON_ACTIVE whenever
 * either global or project-scoped Andon is active.
 */
export function assertAndonNotActive(db: Db, projectId: string): void {
  const blocking = getEffectiveBlockingAndon(db, projectId);
  if (!blocking) return;

  const scopeLabel =
    blocking.scope === 'global'
      ? 'global'
      : `project "${blocking.project_id ?? projectId}"`;
  throw new HttpError(
    409,
    'ANDON_ACTIVE',
    `New claims are halted because ${scopeLabel} Andon cord is active: ${blocking.reason ?? 'no reason provided'}`,
    {
      scope: blocking.scope,
      project_id: blocking.project_id,
      reason: blocking.reason,
      raised_by: blocking.raised_by,
      raised_at: blocking.raised_at,
      source_run_id: blocking.source_run_id,
    },
  );
}

export function buildAndonStatusDTO(db: Db, projectId?: string | null): AndonStatusDTO {
  const globalRecord = getGlobalAndonRecord(db);
  const projectRecord = projectId ? getProjectAndonRecord(db, projectId) : null;

  let primary: AndonRecordDTO | null = null;
  if (globalRecord.active) {
    primary = globalRecord;
  } else if (projectRecord?.active) {
    primary = projectRecord;
  } else if (projectRecord && (projectRecord.updated_at !== null || projectRecord.cleared_at !== null)) {
    primary = projectRecord;
  } else if (globalRecord.updated_at !== null || globalRecord.cleared_at !== null) {
    primary = globalRecord;
  }

  return {
    active: Boolean(globalRecord.active || projectRecord?.active),
    scope: primary ? primary.scope : null,
    project_id: primary ? primary.project_id : projectId ?? null,
    reason: primary ? primary.reason : null,
    raised_by: primary ? primary.raised_by : null,
    raised_at: primary ? primary.raised_at : null,
    cleared_at: primary ? primary.cleared_at : null,
    cleared_by: primary ? primary.cleared_by : null,
    source_run_id: primary ? primary.source_run_id : null,
    updated_at: primary ? primary.updated_at : null,
    global: globalRecord,
    project: projectRecord,
  };
}

export function toSnapshotAndonDTO(db: Db, projectId: string): SnapshotAndonDTO {
  const blocking = getEffectiveBlockingAndon(db, projectId);
  if (!blocking) {
    return {
      active: false,
      scope: null,
      reason: null,
      raised_by: null,
      raised_at: null,
      source_run_id: null,
    };
  }
  return {
    active: true,
    scope: blocking.scope,
    reason: blocking.reason,
    raised_by: blocking.raised_by,
    raised_at: blocking.raised_at,
    source_run_id: blocking.source_run_id,
  };
}
