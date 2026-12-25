import {
  AlertTriangle,
  CheckCircle2,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
} from 'lucide-react';
import type {
  DedupeClassification,
  FailureMode,
  HumanVerification,
  RedactionReason,
  ReproGateState,
  RunStatus,
  SubmissionCategory,
  SubmissionStatus,
  TaskStatus,
  TaskType,
  TriageCategory,
  VerificationTier,
} from '@agent-pm/shared';
import {
  DEDUPE_CLASSIFICATION_META,
  FAILURE_MODE_META,
  HUMAN_VERIFICATION_META,
  PRIORITY_META,
  REDACTION_REASON_META,
  REPRO_GATE_META,
  RUN_STATUS_META,
  SUBMISSION_CATEGORY_META,
  SUBMISSION_STATUS_META,
  TASK_STATUS_META,
  TASK_TYPE_META,
  TRIAGE_CATEGORY_META,
  VERIFICATION_TIER_META,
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

export function VerificationTierBadge({
  tier,
  compact = false,
}: {
  tier: VerificationTier;
  compact?: boolean;
}) {
  const meta = VERIFICATION_TIER_META[tier];
  const Icon =
    tier === 'live-ui-verified'
      ? ShieldCheck
      : tier === 'unit-test-verified'
        ? CheckCircle2
        : tier === 'type-check-only'
          ? AlertTriangle
          : tier === 'verifier-blocked'
            ? ShieldOff
            : ShieldAlert;
  return (
    <span
      data-testid={`verification-tier-badge-${tier}`}
      title={meta.description}
      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium border whitespace-nowrap ${meta.bg} ${meta.text} ${meta.border}`}
    >
      <Icon className="w-3 h-3 shrink-0" />
      <span>{meta.label}</span>
      {!compact && <span className="font-mono text-[10px] opacity-85">({tier})</span>}
    </span>
  );
}

export function RedactionReasonsBadges({
  reasons,
  compact = false,
}: {
  reasons: readonly RedactionReason[] | undefined | null;
  compact?: boolean;
}) {
  if (!reasons || reasons.length === 0) return null;
  return (
    <div
      data-testid="redaction-reasons-badges"
      className="flex flex-wrap items-center gap-1.5"
    >
      {reasons.map((reason) => {
        const meta = REDACTION_REASON_META[reason];
        return (
          <span
            key={reason}
            data-testid={`redaction-reason-tag-${reason}`}
            title={`脱敏审计原因: ${reason}`}
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-medium border whitespace-nowrap ${meta.bg} ${meta.text} ${meta.border}`}
          >
            <span>{meta.label}</span>
            {!compact && <span className="font-mono opacity-80">{reason}</span>}
          </span>
        );
      })}
    </div>
  );
}

export function FailureModeBadge({ mode }: { mode: FailureMode }) {
  const meta = FAILURE_MODE_META[mode] ?? FAILURE_MODE_META.unknown;
  return (
    <span
      data-testid={`failure-mode-badge-${mode}`}
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-mono text-[11px] font-semibold border whitespace-nowrap ${meta.bg} ${meta.text} ${meta.border}`}
    >
      {meta.label}
    </span>
  );
}

export function TriageCategoryBadge({ category }: { category: TriageCategory }) {
  const meta = TRIAGE_CATEGORY_META[category];
  return (
    <span
      data-testid={`triage-category-badge-${category}`}
      className={`inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-medium border whitespace-nowrap ${meta.bg} ${meta.text} ${meta.border}`}
    >
      {meta.label}
    </span>
  );
}

export function DedupeClassificationBadge({
  classification,
  compact = false,
}: {
  classification: DedupeClassification;
  compact?: boolean;
}) {
  const meta = DEDUPE_CLASSIFICATION_META[classification];
  return (
    <span
      data-testid={`dedupe-badge-${classification}`}
      className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium border whitespace-nowrap ${meta.bg} ${meta.text} ${meta.border}`}
    >
      {compact ? meta.shortLabel : meta.label}
    </span>
  );
}

export function ReproGateBadge({
  state,
  compact = false,
}: {
  state: ReproGateState;
  compact?: boolean;
}) {
  const meta = REPRO_GATE_META[state] ?? REPRO_GATE_META.pending;
  const shouldPulse = state === 'reproducing';
  return (
    <span
      data-testid={`repro-gate-badge-${state}`}
      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium border whitespace-nowrap ${meta.bg} ${meta.text} ${meta.border}`}
    >
      <span
        className={`w-1.5 h-1.5 rounded-full shrink-0 ${meta.dot} ${shouldPulse ? 'animate-pulse-soft' : ''}`}
      />
      {compact ? meta.shortLabel : meta.label}
    </span>
  );
}
