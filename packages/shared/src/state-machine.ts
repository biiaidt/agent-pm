export const ACTIVE_RUN_STATUSES = ['claimed', 'coding', 'building', 'testing'] as const;
export const TERMINAL_RUN_STATUSES = [
  'audit_passed',
  'audit_retry',
  'rejected_fabrication',
  'stale',
  'aborted',
] as const;

export const ALLOWED_TASK_TRANSITIONS: Record<string, readonly string[]> = {
  draft: ['draft', 'ready', 'blocked', 'canceled'],
  ready: ['ready', 'draft', 'in_progress', 'blocked', 'canceled'],
  in_progress: ['in_progress', 'in_audit', 'ready', 'blocked', 'canceled'],
  in_audit: ['in_audit', 'done', 'ready', 'blocked', 'canceled'],
  done: ['done', 'ready', 'canceled'],
  blocked: ['blocked', 'ready', 'draft', 'canceled'],
  canceled: ['canceled', 'draft', 'ready'],
};

export function isActiveRunStatus(status: string): boolean {
  return (ACTIVE_RUN_STATUSES as readonly string[]).includes(status);
}

export function isTerminalRunStatus(status: string): boolean {
  return (TERMINAL_RUN_STATUSES as readonly string[]).includes(status);
}

export function canTransitionTask(from: string, to: string): boolean {
  const allowed = ALLOWED_TASK_TRANSITIONS[from];
  if (!allowed) return false;
  return allowed.includes(to);
}

export const PRIORITY_LABELS: Record<number, string> = {
  0: 'P0',
  1: 'P1',
  2: 'P2',
  3: 'P3',
};

export const SUBMISSION_STATUSES = [
  'pending_review',
  'in_review',
  'approved',
  'rejected',
  'already_resolved',
  'duplicate',
  'withdrawn',
] as const;

export const ALLOWED_SUBMISSION_TRANSITIONS: Record<string, readonly string[]> = {
  pending_review: [
    'pending_review',
    'in_review',
    'approved',
    'rejected',
    'already_resolved',
    'duplicate',
    'withdrawn',
  ],
  in_review: [
    'pending_review',
    'approved',
    'rejected',
    'already_resolved',
    'duplicate',
  ],
  approved: [
    'approved',
    'pending_review',
    'in_review',
    'rejected',
    'already_resolved',
    'duplicate',
  ],
  rejected: [
    'rejected',
    'pending_review',
    'in_review',
    'approved',
    'already_resolved',
    'duplicate',
  ],
  already_resolved: [
    'already_resolved',
    'pending_review',
    'in_review',
    'approved',
    'rejected',
    'duplicate',
  ],
  duplicate: [
    'duplicate',
    'pending_review',
    'in_review',
    'approved',
    'rejected',
    'already_resolved',
  ],
  withdrawn: ['withdrawn'],
};

export function canTransitionSubmission(from: string, to: string): boolean {
  const allowed = ALLOWED_SUBMISSION_TRANSITIONS[from];
  if (!allowed) return false;
  return allowed.includes(to);
}
