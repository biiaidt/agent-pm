import {
  REQUIRED_INDEPENDENT_REPRO_ATTEMPTS,
  countConfirmedIndependentReproAttempts,
  type DedupeAppliedDuplicateActionDTO,
  type ReproAttemptDTO,
  type ReproGateState,
  type SourceCoordinates,
  type SubmissionStatus,
  type TriageCategory,
} from '@agent-pm/shared';
import type { AuthActor } from './auth.js';
import { intToBool, parseJson, type Db } from './db.js';
import { HttpError } from './errors.js';

type Row = Record<string, unknown>;

export interface SubmissionTriageSnapshot {
  previous_status: SubmissionStatus;
  previous_review_note: string | null;
  previous_linked_task_keys: string[];
  previous_triage_category: TriageCategory | null;
  previous_triage_receipt_tag: string | null;
  previous_duplicate_of_task_key: string | null;
  previous_duplicate_of_submission_id: string | null;
  created_task_keys: string[];
  captured_at: string;
}

export interface ReproGateBlockCheck {
  blocked: boolean;
  code?:
    | 'REPRO_GATE_OWNED_EXTERNALLY'
    | 'REPRO_GATE_VERIFY_EXISTING_FIX'
    | 'REPRO_GATE_NOT_CONFIRMED';
  message?: string;
  details?: Record<string, unknown>;
}

export function evaluateSubmissionReproGateBlock(subRow: Row): ReproGateBlockCheck {
  const submissionId = String(subRow.id);
  const gate = String(subRow.repro_gate ?? 'pending') as ReproGateState;
  const requireGate = intToBool(subRow.require_repro_gate);
  const attempts = parseJson<ReproAttemptDTO[]>(subRow.repro_attempts_json, []);
  const confirmedCount = countConfirmedIndependentReproAttempts(attempts);

  if (gate === 'owned_externally') {
    const owner =
      subRow.external_owner === null || subRow.external_owner === undefined
        ? 'external owner'
        : String(subRow.external_owner);
    return {
      blocked: true,
      code: 'REPRO_GATE_OWNED_EXTERNALLY',
      message: `Submission "${submissionId}" is marked owned_externally (${owner}); creating or dispatching a fix ticket is forbidden to prevent poaching`,
      details: {
        submission_id: submissionId,
        repro_gate: gate,
        external_owner: owner,
      },
    };
  }

  if (gate === 'verify_existing_fix') {
    const fixRef =
      subRow.candidate_fix_ref === null || subRow.candidate_fix_ref === undefined
        ? 'existing candidate fix'
        : String(subRow.candidate_fix_ref);
    return {
      blocked: true,
      code: 'REPRO_GATE_VERIFY_EXISTING_FIX',
      message: `Submission "${submissionId}" is in verify_existing_fix (${fixRef}); verify the candidate fix instead of authoring a duplicate fix ticket`,
      details: {
        submission_id: submissionId,
        repro_gate: gate,
        candidate_fix_ref: fixRef,
      },
    };
  }

  if (requireGate && gate !== 'repro_confirmed') {
    return {
      blocked: true,
      code: 'REPRO_GATE_NOT_CONFIRMED',
      message: `Submission "${submissionId}" enforces repro_gate (current="${gate}", confirmed_independent_repros=${confirmedCount}/${REQUIRED_INDEPENDENT_REPRO_ATTEMPTS}); record >=${REQUIRED_INDEPENDENT_REPRO_ATTEMPTS} independent confirmed reproduction attempts before dispatching a fix`,
      details: {
        submission_id: submissionId,
        repro_gate: gate,
        require_repro_gate: true,
        confirmed_repro_count: confirmedCount,
        required_repro_count: REQUIRED_INDEPENDENT_REPRO_ATTEMPTS,
      },
    };
  }

  return { blocked: false };
}

export function assertSubmissionAllowsTaskCreation(
  subRow: Row,
  options: { status: string; auto_dispatch: boolean },
): void {
  const submissionId = String(subRow.id);
  const subStatus = String(subRow.status ?? 'pending_review');
  const dedupeClass =
    subRow.dedupe_classification === null || subRow.dedupe_classification === undefined
      ? null
      : String(subRow.dedupe_classification);

  if (dedupeClass === 'confident_duplicate' || subStatus === 'duplicate') {
    const dupTask =
      subRow.duplicate_of_task_key === null || subRow.duplicate_of_task_key === undefined
        ? null
        : String(subRow.duplicate_of_task_key);
    const dupSub =
      subRow.duplicate_of_submission_id === null || subRow.duplicate_of_submission_id === undefined
        ? null
        : String(subRow.duplicate_of_submission_id);
    throw new HttpError(
      409,
      'CONFIDENT_DUPLICATE_BLOCKED',
      `Submission "${submissionId}" is classified as confident_duplicate (${dupTask ?? dupSub ?? 'existing item'}); creating a duplicate ticket is forbidden`,
      {
        submission_id: submissionId,
        dedupe_classification: dedupeClass ?? 'confident_duplicate',
        duplicate_of_task_key: dupTask,
        duplicate_of_submission_id: dupSub,
      },
    );
  }

  const check = evaluateSubmissionReproGateBlock(subRow);
  if (!check.blocked) return;

  // owned_externally and verify_existing_fix ALWAYS block creating a fix ticket.
  if (
    check.code === 'REPRO_GATE_OWNED_EXTERNALLY' ||
    check.code === 'REPRO_GATE_VERIFY_EXISTING_FIX'
  ) {
    throw new HttpError(409, check.code, check.message!, check.details);
  }

  // For require_repro_gate && !repro_confirmed, block dispatching (status=ready or auto_dispatch=true).
  if (options.status === 'ready' || options.auto_dispatch) {
    throw new HttpError(409, check.code!, check.message!, check.details);
  }
}

export function assertSubmissionAllowsTaskDispatch(subRow: Row): void {
  const check = evaluateSubmissionReproGateBlock(subRow);
  if (check.blocked) {
    throw new HttpError(409, check.code!, check.message!, check.details);
  }
}

export function resolveReproGateTransition(params: {
  currentGate: ReproGateState;
  requestedGate?: ReproGateState;
  currentCandidateFixRef: string | null;
  nextCandidateFixRef: string | null;
  candidateFixRefProvided: boolean;
  currentExternalOwner: string | null;
  nextExternalOwner: string | null;
  externalOwnerProvided: boolean;
  attempts: readonly ReproAttemptDTO[];
}): ReproGateState {
  const confirmedCount = countConfirmedIndependentReproAttempts(params.attempts);

  let nextGate: ReproGateState = params.requestedGate ?? params.currentGate;

  // Auto-routing when external_owner or candidate_fix_ref is supplied without an explicit override
  if (params.requestedGate === undefined) {
    if (params.externalOwnerProvided && params.nextExternalOwner) {
      nextGate = 'owned_externally';
    } else if (params.candidateFixRefProvided && params.nextCandidateFixRef) {
      if (nextGate !== 'owned_externally') {
        nextGate = 'verify_existing_fix';
      }
    } else if (
      params.externalOwnerProvided &&
      params.nextExternalOwner === null &&
      params.currentGate === 'owned_externally'
    ) {
      nextGate =
        params.nextCandidateFixRef
          ? 'verify_existing_fix'
          : confirmedCount >= REQUIRED_INDEPENDENT_REPRO_ATTEMPTS
            ? 'repro_confirmed'
            : params.attempts.length > 0
              ? 'reproducing'
              : 'pending';
    } else if (
      params.candidateFixRefProvided &&
      params.nextCandidateFixRef === null &&
      params.currentGate === 'verify_existing_fix'
    ) {
      nextGate =
        confirmedCount >= REQUIRED_INDEPENDENT_REPRO_ATTEMPTS
          ? 'repro_confirmed'
          : params.attempts.length > 0
            ? 'reproducing'
            : 'pending';
    }
  }

  // Hard gate: repro_confirmed requires >= 2 independent confirmed reproduction attempts
  if (nextGate === 'repro_confirmed' && confirmedCount < REQUIRED_INDEPENDENT_REPRO_ATTEMPTS) {
    throw new HttpError(
      422,
      'REPRO_CONFIRMATION_REQUIRES_TWO_ATTEMPTS',
      `Cannot set repro_gate to "repro_confirmed" with only ${confirmedCount} independent confirmed reproduction attempt(s); at least ${REQUIRED_INDEPENDENT_REPRO_ATTEMPTS} are required`,
      {
        confirmed_repro_count: confirmedCount,
        required_repro_count: REQUIRED_INDEPENDENT_REPRO_ATTEMPTS,
      },
    );
  }

  if (nextGate === 'verify_existing_fix' && !params.nextCandidateFixRef) {
    throw new HttpError(
      400,
      'VALIDATION_ERROR',
      '"candidate_fix_ref" (commit SHA or PR URL) is required when repro_gate is "verify_existing_fix"',
    );
  }

  if (nextGate === 'owned_externally' && !params.nextExternalOwner) {
    throw new HttpError(
      400,
      'VALIDATION_ERROR',
      '"external_owner" is required when repro_gate is "owned_externally"',
    );
  }

  return nextGate;
}

export function extractSubmissionSourceLink(subRow: Row): string {
  const coords = parseJson<SourceCoordinates | null>(subRow.source_coordinates_json, null);
  if (coords?.permalink?.trim()) {
    return coords.permalink.trim();
  }
  return `submission:${String(subRow.id)}`;
}

export function applyDuplicateRecurrenceInTx(
  db: Db,
  params: {
    projectId: string;
    dupSubRow: Row;
    targetTaskKey?: string | null;
    targetSubId?: string | null;
    actor: AuthActor;
    now: string;
    recordEventFn: (event: {
      project_id: string;
      task_id?: string | null;
      task_key?: string | null;
      actor_role: string;
      actor_name: string;
      actor_user_id?: string | null;
      event_type: string;
      payload?: Record<string, unknown>;
      created_at?: string;
    }) => void;
  },
): DedupeAppliedDuplicateActionDTO | null {
  const dupSubId = String(params.dupSubRow.id);
  const sourceLink = extractSubmissionSourceLink(params.dupSubRow);

  if (params.targetTaskKey) {
    const taskRow = db
      .prepare('SELECT * FROM tasks WHERE project_id = ? AND UPPER(key) = UPPER(?)')
      .get(params.projectId, params.targetTaskKey) as Row | undefined;
    if (!taskRow) return null;

    const existingDupIds = parseJson<string[]>(taskRow.duplicate_submission_ids_json, []);
    const existingLinks = parseJson<string[]>(taskRow.source_links_json, []);
    const alreadyCounted = existingDupIds.includes(dupSubId);
    const nextDupIds = alreadyCounted ? existingDupIds : [...existingDupIds, dupSubId];
    const nextLinks = existingLinks.includes(sourceLink)
      ? existingLinks
      : [...existingLinks, sourceLink];
    const currentRecurrence = Number(taskRow.recurrence_count ?? 1);
    const nextRecurrence = alreadyCounted ? currentRecurrence : currentRecurrence + 1;

    if (!alreadyCounted || nextLinks.length !== existingLinks.length) {
      db.prepare(
        `UPDATE tasks
         SET recurrence_count = ?, source_links_json = ?, duplicate_submission_ids_json = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        nextRecurrence,
        JSON.stringify(nextLinks),
        JSON.stringify(nextDupIds),
        params.now,
        String(taskRow.id),
      );

      params.recordEventFn({
        project_id: params.projectId,
        task_id: String(taskRow.id),
        task_key: String(taskRow.key),
        actor_role: params.actor.role,
        actor_name: params.actor.display_name ?? params.actor.name,
        actor_user_id: params.actor.user_id,
        event_type: 'task_duplicate_recurrence_recorded',
        payload: {
          duplicate_submission_id: dupSubId,
          source_link: sourceLink,
          recurrence_count: nextRecurrence,
        },
        created_at: params.now,
      });
    }

    // If the task originated from a canonical submission, sync source_links & recurrence there too.
    if (taskRow.source_submission_id) {
      const originSubRow = db
        .prepare('SELECT * FROM submissions WHERE id = ? AND project_id = ?')
        .get(String(taskRow.source_submission_id), params.projectId) as Row | undefined;
      if (originSubRow && String(originSubRow.id) !== dupSubId) {
        const subDupIds = parseJson<string[]>(originSubRow.duplicate_submission_ids_json, []);
        if (!subDupIds.includes(dupSubId)) {
          const subLinks = parseJson<string[]>(originSubRow.source_links_json, []);
          const nextSubLinks = subLinks.includes(sourceLink)
            ? subLinks
            : [...subLinks, sourceLink];
          const nextSubRec = Number(originSubRow.recurrence_count ?? 1) + 1;
          db.prepare(
            `UPDATE submissions
             SET recurrence_count = ?, source_links_json = ?, duplicate_submission_ids_json = ?, updated_at = ?
             WHERE id = ?`,
          ).run(
            nextSubRec,
            JSON.stringify(nextSubLinks),
            JSON.stringify([...subDupIds, dupSubId]),
            params.now,
            String(originSubRow.id),
          );
        }
      }
    }

    return {
      target_type: 'task',
      target_id: String(taskRow.id),
      target_key: String(taskRow.key),
      recurrence_count: nextRecurrence,
      recurrence_incremented: !alreadyCounted,
      source_link_appended: existingLinks.includes(sourceLink) ? null : sourceLink,
      source_links: nextLinks,
    };
  }

  if (params.targetSubId && params.targetSubId !== dupSubId) {
    const targetSubRow = db
      .prepare('SELECT * FROM submissions WHERE id = ? AND project_id = ?')
      .get(params.targetSubId, params.projectId) as Row | undefined;
    if (!targetSubRow) return null;

    const existingDupIds = parseJson<string[]>(targetSubRow.duplicate_submission_ids_json, []);
    const existingLinks = parseJson<string[]>(targetSubRow.source_links_json, []);
    const alreadyCounted = existingDupIds.includes(dupSubId);
    const nextDupIds = alreadyCounted ? existingDupIds : [...existingDupIds, dupSubId];
    const nextLinks = existingLinks.includes(sourceLink)
      ? existingLinks
      : [...existingLinks, sourceLink];
    const currentRecurrence = Number(targetSubRow.recurrence_count ?? 1);
    const nextRecurrence = alreadyCounted ? currentRecurrence : currentRecurrence + 1;

    if (!alreadyCounted || nextLinks.length !== existingLinks.length) {
      db.prepare(
        `UPDATE submissions
         SET recurrence_count = ?, source_links_json = ?, duplicate_submission_ids_json = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        nextRecurrence,
        JSON.stringify(nextLinks),
        JSON.stringify(nextDupIds),
        params.now,
        String(targetSubRow.id),
      );

      params.recordEventFn({
        project_id: params.projectId,
        actor_role: params.actor.role,
        actor_name: params.actor.display_name ?? params.actor.name,
        actor_user_id: params.actor.user_id,
        event_type: 'submission_duplicate_recurrence_recorded',
        payload: {
          canonical_submission_id: String(targetSubRow.id),
          duplicate_submission_id: dupSubId,
          source_link: sourceLink,
          recurrence_count: nextRecurrence,
        },
        created_at: params.now,
      });
    }

    return {
      target_type: 'submission',
      target_id: String(targetSubRow.id),
      target_key: null,
      recurrence_count: nextRecurrence,
      recurrence_incremented: !alreadyCounted,
      source_link_appended: existingLinks.includes(sourceLink) ? null : sourceLink,
      source_links: nextLinks,
    };
  }

  return null;
}

export function captureOrUpdateTriageSnapshotInTx(
  db: Db,
  subRow: Row,
  now: string,
  extraCreatedTaskKey?: string,
): SubmissionTriageSnapshot {
  const existing = parseJson<SubmissionTriageSnapshot | null>(
    subRow.last_triage_snapshot_json,
    null,
  );
  const currentStatus = String(subRow.status ?? 'pending_review') as SubmissionStatus;
  const base: SubmissionTriageSnapshot = existing ?? {
    previous_status:
      currentStatus === 'pending_review' || currentStatus === 'in_review'
        ? currentStatus
        : 'pending_review',
    previous_review_note:
      subRow.review_note === null || subRow.review_note === undefined
        ? null
        : String(subRow.review_note),
    previous_linked_task_keys: parseJson<string[]>(subRow.linked_task_keys_json, []),
    previous_triage_category:
      subRow.triage_category === null || subRow.triage_category === undefined
        ? null
        : (String(subRow.triage_category) as TriageCategory),
    previous_triage_receipt_tag:
      subRow.triage_receipt_tag === null || subRow.triage_receipt_tag === undefined
        ? null
        : String(subRow.triage_receipt_tag),
    previous_duplicate_of_task_key:
      subRow.duplicate_of_task_key === null || subRow.duplicate_of_task_key === undefined
        ? null
        : String(subRow.duplicate_of_task_key),
    previous_duplicate_of_submission_id:
      subRow.duplicate_of_submission_id === null || subRow.duplicate_of_submission_id === undefined
        ? null
        : String(subRow.duplicate_of_submission_id),
    created_task_keys: [],
    captured_at: now,
  };

  if (extraCreatedTaskKey) {
    const upper = extraCreatedTaskKey.toUpperCase();
    if (!base.created_task_keys.includes(upper)) {
      base.created_task_keys = [...base.created_task_keys, upper];
    }
  }

  db.prepare('UPDATE submissions SET last_triage_snapshot_json = ?, updated_at = ? WHERE id = ?').run(
    JSON.stringify(base),
    now,
    String(subRow.id),
  );

  return base;
}
