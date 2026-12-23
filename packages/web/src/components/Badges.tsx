import type {
  HumanVerification,
  RunStatus,
  SubmissionCategory,
  SubmissionStatus,
  TaskStatus,
  TaskType,
} from '@agent-pm/shared';
import {
  HUMAN_VERIFICATION_META,
  PRIORITY_META,
  RUN_STATUS_META,
  SUBMISSION_CATEGORY_META,
  SUBMISSION_STATUS_META,
  TASK_STATUS_META,
  TASK_TYPE_META,
} from '../utils';

export function PriorityBadge({ priority }: { priority: number }) {
  const meta = PRIORITY_META[priority] ?? PRIORITY_META[3];
  return (
    <span
      className={`inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-mono font-semibold border tabular-nums ${meta.bg} ${meta.text} ${meta.border}`}
    >
      {meta.label}
    </span>
  );
}

export function TaskTypeBadge({ type }: { type: TaskType }) {
  const meta = TASK_TYPE_META[type] ?? TASK_TYPE_META.feature;
  return (
    <span
      className={`inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-medium border ${meta.bg} ${meta.text} ${meta.border}`}
    >
      {meta.label}
    </span>
  );
}

export function TaskStatusBadge({
  status,
  pulse = false,
}: {
  status: TaskStatus;
  pulse?: boolean;
}) {
  const meta = TASK_STATUS_META[status] ?? TASK_STATUS_META.draft;
  const shouldPulse = pulse || status === 'in_progress' || status === 'in_audit';
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium border whitespace-nowrap ${meta.bg} ${meta.text} ${meta.border}`}
    >
      <span
        className={`w-1.5 h-1.5 rounded-full shrink-0 ${meta.dot} ${shouldPulse ? 'animate-pulse-soft' : ''}`}
      />
      {meta.label}
    </span>
  );
}

export function RunStatusBadge({ status }: { status: RunStatus }) {
  const meta = RUN_STATUS_META[status] ?? RUN_STATUS_META.claimed;
  const isLive =
    status === 'claimed' ||
    status === 'coding' ||
    status === 'building' ||
    status === 'testing';
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium border whitespace-nowrap ${meta.bg} ${meta.text} ${meta.border}`}
    >
      {isLive && <span className="w-1.5 h-1.5 rounded-full bg-current animate-pulse-soft" />}
      {meta.label}
    </span>
  );
}

export function HumanVerificationBadge({
  status,
}: {
  status: HumanVerification;
}) {
  if (status === 'none') {
    return <span className="text-zinc-600 text-xs">—</span>;
  }
  const meta = HUMAN_VERIFICATION_META[status];
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium border whitespace-nowrap ${meta.bg} ${meta.text} ${meta.border}`}
    >
      {meta.label}
    </span>
  );
}

export function SubmissionCategoryBadge({ category }: { category: SubmissionCategory }) {
  const meta = SUBMISSION_CATEGORY_META[category] ?? SUBMISSION_CATEGORY_META.bug;
  return (
    <span
      className={`inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-medium border whitespace-nowrap ${meta.bg} ${meta.text} ${meta.border}`}
    >
      {meta.label}
    </span>
  );
}

export function SubmissionStatusBadge({ status }: { status: SubmissionStatus }) {
  const meta = SUBMISSION_STATUS_META[status] ?? SUBMISSION_STATUS_META.pending_review;
  const shouldPulse = status === 'in_review';
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium border whitespace-nowrap ${meta.bg} ${meta.text} ${meta.border}`}
    >
      <span
        className={`w-1.5 h-1.5 rounded-full shrink-0 ${meta.dot} ${shouldPulse ? 'animate-pulse-soft' : ''}`}
      />
      {meta.label}
    </span>
  );
}
