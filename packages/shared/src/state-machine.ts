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
