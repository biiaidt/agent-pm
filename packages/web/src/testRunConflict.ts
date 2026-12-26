import type {
  TestRunConflictCode,
  TestRunConflictExistingDTO,
  TestRunDTO,
} from '@agent-pm/shared';

export interface ExtractedTestRunConflict {
  code: TestRunConflictCode;
  message: string;
  existingRun: TestRunConflictExistingDTO;
}

const CONFLICT_CODES = new Set<string>([
  'ACTIVE_TEST_RUN_EXISTS',
  'DUPLICATE_RERUN_CONFLICT',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseExistingRun(raw: unknown): TestRunConflictExistingDTO | null {
  if (!isRecord(raw)) return null;
  const testTaskId =
    typeof raw.test_task_id === 'string' && raw.test_task_id.trim()
      ? raw.test_task_id.trim()
      : typeof raw.key === 'string' && raw.key.trim()
        ? raw.key.trim()
        : '';
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : '';
  if (!testTaskId || !id) return null;
  const round =
    typeof raw.round === 'number'
      ? raw.round
      : typeof raw.round_no === 'number'
        ? raw.round_no
        : 1;
  const artifactRaw = isRecord(raw.artifact) ? raw.artifact : {};
  return {
    id,
    key: testTaskId,
    test_task_id: testTaskId,
    project_id: typeof raw.project_id === 'string' ? raw.project_id : '',
    suite_id: typeof raw.suite_id === 'string' ? raw.suite_id : '',
    suite_key: typeof raw.suite_key === 'string' ? raw.suite_key : '',
    suite_name: typeof raw.suite_name === 'string' ? raw.suite_name : '',
    status: (typeof raw.status === 'string'
      ? raw.status
      : 'queued') as TestRunConflictExistingDTO['status'],
    variant_key: typeof raw.variant_key === 'string' ? raw.variant_key : null,
    scope: raw.scope === 'delta_plus_smoke' ? 'delta_plus_smoke' : 'full',
    spec_ref: typeof raw.spec_ref === 'string' ? raw.spec_ref : null,
    round,
    round_no: round,
    parent_run_id: typeof raw.parent_run_id === 'string' ? raw.parent_run_id : null,
    parent_test_task_id:
      typeof raw.parent_test_task_id === 'string' ? raw.parent_test_task_id : null,
    root_run_id: typeof raw.root_run_id === 'string' ? raw.root_run_id : id,
    root_test_task_id:
      typeof raw.root_test_task_id === 'string' ? raw.root_test_task_id : testTaskId,
    artifact: {
      version: typeof artifactRaw.version === 'string' ? artifactRaw.version : '',
      ...(typeof artifactRaw.build_number === 'string'
        ? { build_number: artifactRaw.build_number }
        : {}),
      ...(typeof artifactRaw.channel === 'string' ? { channel: artifactRaw.channel } : {}),
      ...(typeof artifactRaw.installer_url === 'string'
        ? { installer_url: artifactRaw.installer_url }
        : {}),
      ...(typeof artifactRaw.sha256 === 'string' ? { sha256: artifactRaw.sha256 } : {}),
      commits: Array.isArray(artifactRaw.commits) ? artifactRaw.commits : [],
    },
    idempotency_key: typeof raw.idempotency_key === 'string' ? raw.idempotency_key : null,
    created_at: typeof raw.created_at === 'string' ? raw.created_at : '',
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : '',
  };
}

/**
 * Extracts structured 409 concurrency / duplicate-rerun conflict info from an ApiError
 * (or compatible error object) returned by POST /test-runs or POST /rerun.
 */
export function extractTestRunConflict(err: unknown): ExtractedTestRunConflict | null {
  if (!err || typeof err !== 'object') return null;
  const e = err as { status?: unknown; code?: unknown; message?: unknown; details?: unknown };
  if (e.status !== 409) return null;
  if (typeof e.code !== 'string' || !CONFLICT_CODES.has(e.code)) return null;

  const details = isRecord(e.details) ? e.details : null;
  const existingRun = parseExistingRun(details?.existing_run ?? details);
  if (!existingRun) return null;

  return {
    code: e.code as TestRunConflictCode,
    message: typeof e.message === 'string' ? e.message : '检测到并发或重复测试单冲突',
    existingRun,
  };
}

export interface TestRunReasonBanner {
  kind: 'canceled' | 'blocked';
  label: '取消原因' | '阻断摘要';
  reason: string;
}

/**
 * APM-31 AC-3: Strictly distinguish `canceled` vs `blocked` reason semantics so
 * canceled runs render neutral "取消原因" instead of red "阻断摘要".
 */
export function getTestRunReasonBanner(
  run: Pick<TestRunDTO, 'status' | 'blocked_reason'>,
): TestRunReasonBanner | null {
  const reason = (run.blocked_reason ?? '').trim();
  if (!reason) return null;
  if (run.status === 'canceled') {
    return { kind: 'canceled', label: '取消原因', reason };
  }
  if (run.status === 'blocked') {
    return { kind: 'blocked', label: '阻断摘要', reason };
  }
  return null;
}

export interface FilterTestHubRunsOptions {
  statusFilter: string;
  suiteFilter: string;
  hideCanceled: boolean;
  search: string;
}

export function filterTestHubRuns(
  runs: TestRunDTO[],
  options: FilterTestHubRunsOptions,
): TestRunDTO[] {
  const q = options.search.trim().toLowerCase();
  return runs.filter((r) => {
    if (options.hideCanceled && options.statusFilter !== 'canceled' && r.status === 'canceled') {
      return false;
    }
    if (options.statusFilter === 'active' && r.status !== 'queued' && r.status !== 'running') {
      return false;
    }
    if (
      options.statusFilter !== 'all' &&
      options.statusFilter !== 'active' &&
      r.status !== options.statusFilter
    ) {
      return false;
    }
    if (options.suiteFilter !== 'all' && r.suite_id !== options.suiteFilter) return false;
    if (q) {
      const hay =
        `${r.test_task_id} ${r.suite_name} ${r.suite_key} ${r.variant_key ?? ''} ${r.spec_ref ?? ''} ${r.scope ?? ''} ${r.artifact.version} ${r.artifact.build_number ?? ''} ${r.artifact.channel ?? ''} ${r.note ?? ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}
