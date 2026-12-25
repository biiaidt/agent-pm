import { z } from 'zod';

// --- Immutable Source Coordinates (AC-1) ---

export const SourceCoordinatesSchema = z
  .object({
    platform: z.string().trim().min(1).max(60),
    channel_id: z.string().trim().min(1).max(160),
    thread_id: z.string().trim().min(1).max(160).optional(),
    message_id: z.string().trim().min(1).max(160).optional(),
    permalink: z.string().trim().min(1).max(2000),
  })
  .superRefine((data, ctx) => {
    if (!data.thread_id && !data.message_id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['thread_id'],
        message: 'At least one of "thread_id" or "message_id" is required in source_coordinates',
      });
    }
  });
export type SourceCoordinates = z.infer<typeof SourceCoordinatesSchema>;

export function normalizePermalink(permalink: string): string {
  const trimmed = permalink.trim();
  try {
    const u = new URL(trimmed);
    // Normalize scheme & host case and strip trailing slash on non-root pathname for stable idempotency
    u.protocol = u.protocol.toLowerCase();
    u.hostname = u.hostname.toLowerCase();
    if (u.pathname.length > 1 && u.pathname.endsWith('/')) {
      u.pathname = u.pathname.slice(0, -1);
    }
    return u.toString();
  } catch {
    return trimmed;
  }
}

// --- Triage Categories & Dedupe Classification (AC-2) ---

export const TriageCategorySchema = z.enum([
  'bug',
  'performance',
  'feature',
  'question',
  'reroute',
]);
export type TriageCategory = z.infer<typeof TriageCategorySchema>;

export const DedupeClassificationSchema = z.enum([
  'confident_duplicate',
  'possibly_related',
  'weak_resemblance',
  'no_match',
]);
export type DedupeClassification = z.infer<typeof DedupeClassificationSchema>;

export const DedupeRecommendedActionSchema = z.enum([
  'append_recurrence_and_block_new_ticket',
  'link_related_for_human_review',
  'note_weak_link',
  'proceed_to_triage',
]);
export type DedupeRecommendedAction = z.infer<typeof DedupeRecommendedActionSchema>;

export const DedupeCheckInputSchema = z.object({
  error_signature: z.string().trim().max(500).optional(),
  module_area: z.string().trim().max(200).optional(),
  trigger_path: z.string().trim().max(500).optional(),
  symptom_keywords: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
  time_window_hours: z
    .number()
    .int()
    .min(1)
    .max(24 * 365)
    .default(24 * 30),
  include_closed: z.boolean().default(true),
  max_candidates: z.number().int().min(1).max(50).default(10),
  auto_apply_duplicate: z.boolean().default(true),
});
export type DedupeCheckInput = z.infer<typeof DedupeCheckInputSchema>;

export interface ExtractedTriageSignals {
  error_signature: string | null;
  module_area: string | null;
  trigger_path: string | null;
  symptom_keywords: string[];
}

export interface DedupeDimensionScores {
  error_signature: number;
  module_area: number;
  trigger_path: number;
  symptom_keywords: number;
  time_proximity: number;
}

export interface DedupeCandidateDTO {
  target_type: 'task' | 'submission';
  target_id: string;
  target_key: string | null;
  title: string;
  status: string;
  score: number;
  classification: DedupeClassification;
  matched_dimensions: DedupeDimensionScores;
  reasons: string[];
  created_at: string;
}

export interface DedupeAppliedDuplicateActionDTO {
  target_type: 'task' | 'submission';
  target_id: string;
  target_key: string | null;
  recurrence_count: number;
  recurrence_incremented: boolean;
  source_link_appended: string | null;
  source_links: string[];
}

export interface DedupeCheckResultDTO {
  submission_id: string;
  classification: DedupeClassification;
  top_match: DedupeCandidateDTO | null;
  candidates: DedupeCandidateDTO[];
  extracted_signals: ExtractedTriageSignals;
  time_window_hours: number;
  recommended_action: DedupeRecommendedAction;
  applied_duplicate_action: DedupeAppliedDuplicateActionDTO | null;
  checked_at: string;
}

export function formatTriageReceiptTag(params: {
  triage_category?: TriageCategory | null;
  linked_task_keys?: readonly string[];
  duplicate_of_task_key?: string | null;
  status?: string | null;
  repro_gate?: ReproGateState | null;
}): string | null {
  const cat = params.triage_category;
  if (!cat) return null;
  if (params.duplicate_of_task_key) {
    return `[triage:${cat}] task=${params.duplicate_of_task_key.toUpperCase()} duplicate=true`;
  }
  const primaryTask = params.linked_task_keys?.[0];
  if (primaryTask) {
    return `[triage:${cat}] task=${primaryTask.toUpperCase()}`;
  }
  if (params.repro_gate === 'verify_existing_fix') {
    return `[triage:${cat}] gate=verify_existing_fix`;
  }
  if (params.repro_gate === 'owned_externally') {
    return `[triage:${cat}] gate=owned_externally`;
  }
  if (params.status) {
    return `[triage:${cat}] status=${params.status}`;
  }
  return `[triage:${cat}]`;
}

// --- Benny-Style Repro Gate (AC-3) ---

export const REQUIRED_INDEPENDENT_REPRO_ATTEMPTS = 2;

export const ReproGateStateSchema = z.enum([
  'pending',
  'reproducing',
  'repro_confirmed',
  'could_not_reproduce',
  'blocked',
  'verify_existing_fix',
  'owned_externally',
]);
export type ReproGateState = z.infer<typeof ReproGateStateSchema>;

export const ReproAttemptInputSchema = z.object({
  run_label: z.string().trim().min(1).max(120).optional(),
  environment: z.string().trim().min(1).max(300),
  steps: z.array(z.string().trim().min(1).max(1000)).min(1).max(50),
  expected: z.string().trim().min(1).max(2000),
  observed: z.string().trim().min(1).max(2000),
  divergence_point: z.string().trim().min(1).max(1000),
  state_cross_check: z.string().trim().min(1).max(2000),
  evidence_refs: z.array(z.string().trim().min(1).max(500)).min(1).max(20),
  reproduced: z.boolean(),
  independent_session_id: z.string().trim().min(1).max(200).optional(),
  recorded_by: z.string().trim().min(1).max(120).optional(),
});
export type ReproAttemptInput = z.infer<typeof ReproAttemptInputSchema>;

export interface ReproAttemptDTO {
  attempt_no: number;
  run_label: string | null;
  environment: string;
  steps: string[];
  expected: string;
  observed: string;
  divergence_point: string;
  state_cross_check: string;
  evidence_refs: string[];
  reproduced: boolean;
  independent_session_id: string | null;
  recorded_by: string;
  recorded_at: string;
}

export const VerifyExistingFixResultSchema = z.object({
  candidate_fix_ref: z.string().trim().min(1).max(500),
  baseline_reproduced: z.boolean(),
  fix_verified: z.boolean(),
  evidence_refs: z.array(z.string().trim().min(1).max(500)).min(1).max(20),
  notes: z.string().trim().max(3000).optional(),
  verified_by: z.string().trim().max(120).optional(),
  verified_at: z.string().optional(),
});
export type VerifyExistingFixResult = z.infer<typeof VerifyExistingFixResultSchema>;

export const UpdateReproGateSchema = z.object({
  require_repro_gate: z.boolean().optional(),
  repro_gate: ReproGateStateSchema.optional(),
  candidate_fix_ref: z.string().trim().min(1).max(500).nullable().optional(),
  external_owner: z.string().trim().min(1).max(200).nullable().optional(),
  verify_fix_result: VerifyExistingFixResultSchema.nullable().optional(),
  note: z.string().trim().max(2000).optional(),
});
export type UpdateReproGateInput = z.infer<typeof UpdateReproGateSchema>;

export function countConfirmedIndependentReproAttempts(
  attempts: readonly ReproAttemptDTO[],
): number {
  const seenSessions = new Set<string>();
  const seenEvidenceSets = new Set<string>();
  let count = 0;

  for (const a of attempts) {
    if (!a.reproduced) continue;
    if (
      !a.steps ||
      a.steps.length === 0 ||
      !a.expected?.trim() ||
      !a.observed?.trim() ||
      !a.divergence_point?.trim() ||
      !a.state_cross_check?.trim() ||
      !a.evidence_refs ||
      a.evidence_refs.length === 0
    ) {
      continue;
    }

    if (a.independent_session_id) {
      const sid = a.independent_session_id.trim().toLowerCase();
      if (seenSessions.has(sid)) continue;
      seenSessions.add(sid);
    }

    const evKey = [...a.evidence_refs]
      .map((e) => e.trim().toLowerCase())
      .sort()
      .join('|');
    if (seenEvidenceSets.has(evKey)) continue;
    seenEvidenceSets.add(evKey);

    count += 1;
  }

  return count;
}

export function evaluateReproAttemptIndependence(
  existingAttempts: readonly ReproAttemptDTO[],
  incoming: ReproAttemptInput,
): { independent: true } | { independent: false; reason: string } {
  if (!incoming.reproduced) {
    return { independent: true };
  }

  const incomingSid = incoming.independent_session_id?.trim().toLowerCase() ?? null;
  const incomingEvKey = [...incoming.evidence_refs]
    .map((e) => e.trim().toLowerCase())
    .sort()
    .join('|');

  for (const prev of existingAttempts) {
    if (!prev.reproduced) continue;
    if (incomingSid && prev.independent_session_id) {
      if (prev.independent_session_id.trim().toLowerCase() === incomingSid) {
        return {
          independent: false,
          reason: `Repro attempt reuses independent_session_id "${incoming.independent_session_id}" from attempt #${prev.attempt_no}; each confirmed reproduction must run in an independent session`,
        };
      }
    }
    const prevEvKey = [...prev.evidence_refs]
      .map((e) => e.trim().toLowerCase())
      .sort()
      .join('|');
    if (prevEvKey === incomingEvKey) {
      return {
        independent: false,
        reason: `Repro attempt reuses identical evidence_refs from attempt #${prev.attempt_no}; each confirmed reproduction must supply fresh independent evidence`,
      };
    }
  }

  return { independent: true };
}

// --- Atomic Compensation Rollback (AC-4) ---

export const CompensateSubmissionSchema = z.object({
  reason: z.string().trim().min(1).max(2000),
  channel_error: z.string().trim().max(2000).optional(),
  task_keys: z.array(z.string().trim().min(1).max(40)).max(50).optional(),
  rollback_status: z.enum(['pending_review', 'in_review']).optional(),
});
export type CompensateSubmissionInput = z.infer<typeof CompensateSubmissionSchema>;

export interface CompensationRecordDTO {
  compensated_at: string;
  compensated_by: string;
  reason: string;
  channel_error: string | null;
  canceled_task_keys: string[];
  from_status: string;
  to_status: string;
}

export interface CompensateSubmissionResponseDTO {
  compensated: true;
  submission_id: string;
  canceled_task_keys: string[];
  restored_status: string;
  reason: string;
  channel_error: string | null;
  compensated_at: string;
}

// --- Multi-Dimensional Dedupe Scoring Engine (AC-2) ---

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'that',
  'this',
  'from',
  'into',
  'when',
  'then',
  'after',
  'before',
  'over',
  'under',
  'error',
  'issue',
  'problem',
  'bug',
  'failed',
  'fail',
  'not',
  'are',
  'was',
  'were',
  'has',
  'have',
  'had',
  'can',
  'could',
  'should',
  'would',
  'does',
  'did',
  'will',
  'user',
  'users',
  'page',
  'app',
  'packages',
  'package',
  'src',
  'apps',
  'lib',
  'modules',
  'module',
  'services',
  'service',
  'trigger',
  'path',
  'api',
  'get',
  'post',
  'put',
  'patch',
  'delete',
  'http',
  'https',
  'err',
]);

function normalizeSignalString(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw
    .trim()
    .toLowerCase()
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>')
    .replace(/0x[0-9a-f]+/gi, '<hex>')
    .replace(/\b\d{4}-\d{2}-\d{2}t\d{2}:\d{2}:\d{2}(?:\.\d+)?z?\b/gi, '<ts>')
    .replace(/\s+/g, ' ');
}

export function tokenizeText(raw: string): Set<string> {
  const normalized = normalizeSignalString(raw);
  const tokens = new Set<string>();
  if (!normalized) return tokens;

  // Latin / identifier / path tokens
  const wordMatches = normalized.match(/[a-z0-9_./:-]{2,}/g) ?? [];
  for (const rawTok of wordMatches) {
    const cleaned = rawTok.replace(/^[./:-]+|[./:-]+$/g, '');
    if (cleaned.length >= 2 && !STOP_WORDS.has(cleaned)) {
      tokens.add(cleaned);
    }
    // Also split compound paths/identifiers like "player/renderer" or "ERR_SURFACE_LOST"
    const subParts = cleaned.split(/[/_.:-]+/).filter((p) => p.length >= 2 && !STOP_WORDS.has(p));
    for (const part of subParts) {
      tokens.add(part);
    }
  }

  // CJK characters -> 2-char bigrams for robust Chinese symptom matching
  const cjkRuns = normalized.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
  for (const run of cjkRuns) {
    if (run.length <= 4) {
      tokens.add(run);
    }
    for (let i = 0; i < run.length - 1; i += 1) {
      tokens.add(run.slice(i, i + 2));
    }
  }

  return tokens;
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) intersection += 1;
  }
  if (intersection === 0) return 0;
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function overlapCoefficient(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) intersection += 1;
  }
  const denom = Math.min(a.size, b.size);
  return denom === 0 ? 0 : intersection / denom;
}

export function extractTriageSignals(input: {
  title: string;
  description: string;
  error_signature?: string | null;
  module_area?: string | null;
  trigger_path?: string | null;
  symptom_keywords?: readonly string[];
}): ExtractedTriageSignals {
  const combined = `${input.title}\n${input.description}`;

  // 1. Error / crash signature extraction
  let errorSig = input.error_signature?.trim() || null;
  if (!errorSig) {
    const errPatterns = [
      /\b([A-Z][A-Za-z0-9_]*(?:Error|Exception|Panic|Crash|Fault):\s*[^\n]{3,140})/,
      /\b(ERR_[A-Z0-9_]{3,80}|E[A-Z]{3,30}|SIG(?:SEGV|ABRT|BUS|KILL|ILL))\b/,
      /\b(HTTP\s+[45]\d\d\s+[A-Z_]{3,60}|[45]\d\d\s+[A-Z][A-Z0-9_]{3,60})\b/,
      /(?:at\s+[A-Za-z0-9_.$<>]+\s+\([^)\n]{3,120}\))/,
    ];
    for (const pat of errPatterns) {
      const m = pat.exec(combined);
      if (m) {
        errorSig = (m[1] ?? m[0]).trim().slice(0, 240);
        break;
      }
    }
  }

  // 2. Module area extraction
  let moduleArea = input.module_area?.trim() || null;
  if (!moduleArea) {
    const modMatch =
      /(?:module|area|component|模块|区域)\s*[:：]\s*([^\n,;，；]{2,100})/i.exec(combined) ??
      /\b((?:packages|src|apps|services|lib|modules)\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)?)\b/.exec(
        combined,
      );
    if (modMatch) {
      moduleArea = modMatch[1].trim().slice(0, 160);
    }
  }

  // 3. Trigger path extraction
  let triggerPath = input.trigger_path?.trim() || null;
  if (!triggerPath) {
    const trigMatch =
      /(?:trigger(?:_path)?|path|route|endpoint|触发路径|复现路径)\s*[:：]\s*([^\n]{3,200})/i.exec(
        combined,
      ) ??
      /\b((?:GET|POST|PUT|PATCH|DELETE)\s+\/[A-Za-z0-9_/:.-]{2,140})\b/.exec(combined);
    if (trigMatch) {
      triggerPath = trigMatch[1].trim().slice(0, 240);
    }
  }

  // 4. Symptom keywords
  const kwSet = new Set<string>();
  if (input.symptom_keywords) {
    for (const kw of input.symptom_keywords) {
      const trimmed = kw.trim();
      if (trimmed) kwSet.add(trimmed);
    }
  }
  if (kwSet.size === 0) {
    const titleTokens = tokenizeText(input.title);
    for (const tok of titleTokens) {
      if (kwSet.size >= 12) break;
      kwSet.add(tok);
    }
  }

  return {
    error_signature: errorSig,
    module_area: moduleArea,
    trigger_path: triggerPath,
    symptom_keywords: Array.from(kwSet),
  };
}

function scoreStringDimension(
  a: string | null,
  b: string | null,
  bFullText: string,
  aFullText: string,
): number {
  const normA = normalizeSignalString(a);
  const normB = normalizeSignalString(b);
  const normBFull = normalizeSignalString(bFullText);
  const normAFull = normalizeSignalString(aFullText);

  if (normA && normB) {
    if (normA === normB) return 1.0;
    if (normA.includes(normB) || normB.includes(normA)) {
      const ratio = Math.min(normA.length, normB.length) / Math.max(normA.length, normB.length);
      return Number((0.72 + 0.23 * ratio).toFixed(4));
    }
    const tokA = tokenizeText(normA);
    const tokB = tokenizeText(normB);
    const jac = jaccardSimilarity(tokA, tokB);
    const ov = overlapCoefficient(tokA, tokB);
    return Number((0.6 * jac + 0.4 * ov).toFixed(4));
  }

  // One side explicit, check if mentioned in the other side's full text
  if (normA && normBFull) {
    if (normBFull.includes(normA)) return 0.92;
    const tokA = tokenizeText(normA);
    const tokB = tokenizeText(normBFull);
    const ov = overlapCoefficient(tokA, tokB);
    return ov >= 0.5 ? Number((0.75 * ov).toFixed(4)) : 0;
  }

  if (normB && normAFull) {
    if (normAFull.includes(normB)) return 0.92;
    const tokA = tokenizeText(normAFull);
    const tokB = tokenizeText(normB);
    const ov = overlapCoefficient(tokA, tokB);
    return ov >= 0.5 ? Number((0.75 * ov).toFixed(4)) : 0;
  }

  return 0;
}

export function classifyDedupeScore(
  score: number,
  dims: DedupeDimensionScores,
): DedupeClassification {
  // High-confidence rule: strong score OR exact/near-exact error signature paired with module or trigger match
  if (
    score >= 0.78 ||
    (dims.error_signature >= 0.9 &&
      (dims.module_area >= 0.65 || dims.trigger_path >= 0.65 || dims.symptom_keywords >= 0.55))
  ) {
    return 'confident_duplicate';
  }
  if (score >= 0.45) {
    return 'possibly_related';
  }
  if (score >= 0.18) {
    return 'weak_resemblance';
  }
  return 'no_match';
}

export function recommendedActionForDedupe(
  classification: DedupeClassification,
): DedupeRecommendedAction {
  switch (classification) {
    case 'confident_duplicate':
      return 'append_recurrence_and_block_new_ticket';
    case 'possibly_related':
      return 'link_related_for_human_review';
    case 'weak_resemblance':
      return 'note_weak_link';
    case 'no_match':
      return 'proceed_to_triage';
  }
}

export interface DedupeTargetRecord {
  target_type: 'task' | 'submission';
  target_id: string;
  target_key: string | null;
  title: string;
  description: string;
  status: string;
  error_signature?: string | null;
  module_area?: string | null;
  trigger_path?: string | null;
  symptom_keywords?: readonly string[];
  created_at: string;
}

export function evaluateDedupeCandidate(
  source: {
    title: string;
    description: string;
    signals: ExtractedTriageSignals;
    created_at: string;
  },
  candidate: DedupeTargetRecord,
  timeWindowHours: number,
): DedupeCandidateDTO | null {
  const srcMs = Date.parse(source.created_at);
  const candMs = Date.parse(candidate.created_at);
  const diffHours =
    Number.isFinite(srcMs) && Number.isFinite(candMs)
      ? Math.abs(srcMs - candMs) / 3_600_000
      : 0;

  // Enforce time window strictly
  if (diffHours > timeWindowHours) {
    return null;
  }

  const candSignals = extractTriageSignals({
    title: candidate.title,
    description: candidate.description,
    error_signature: candidate.error_signature,
    module_area: candidate.module_area,
    trigger_path: candidate.trigger_path,
    symptom_keywords: candidate.symptom_keywords,
  });

  const srcFullText = `${source.title}\n${source.description}`;
  const candFullText = `${candidate.title}\n${candidate.description}`;

  const errScore = scoreStringDimension(
    source.signals.error_signature,
    candSignals.error_signature,
    candFullText,
    srcFullText,
  );
  const modScore = scoreStringDimension(
    source.signals.module_area,
    candSignals.module_area,
    candFullText,
    srcFullText,
  );
  const trigScore = scoreStringDimension(
    source.signals.trigger_path,
    candSignals.trigger_path,
    candFullText,
    srcFullText,
  );

  // Symptom / keyword overlap combining explicit keywords + title/description tokens
  const srcKwTokens = tokenizeText(
    `${source.signals.symptom_keywords.join(' ')} ${source.title} ${source.description}`,
  );
  const candKwTokens = tokenizeText(
    `${candSignals.symptom_keywords.join(' ')} ${candidate.title} ${candidate.description}`,
  );
  const explicitSrcKw = new Set(
    source.signals.symptom_keywords.flatMap((k) => Array.from(tokenizeText(k))),
  );
  const explicitCandKw = new Set(
    candSignals.symptom_keywords.flatMap((k) => Array.from(tokenizeText(k))),
  );

  const kwJac = jaccardSimilarity(srcKwTokens, candKwTokens);
  const explicitKwSim =
    explicitSrcKw.size > 0 && explicitCandKw.size > 0
      ? 0.5 * jaccardSimilarity(explicitSrcKw, explicitCandKw) +
        0.5 * overlapCoefficient(explicitSrcKw, explicitCandKw)
      : 0;
  const symScore = Number(Math.min(1, Math.max(kwJac, explicitKwSim)).toFixed(4));

  // Time proximity only contributes when there is actual content overlap
  const rawTimeProximity =
    diffHours <= 24 ? 1.0 : diffHours <= 24 * 7 ? 0.7 : 0.4;
  const contentSignalMax = Math.max(errScore, modScore, trigScore, symScore);
  const timeProximity = contentSignalMax > 0.05 ? rawTimeProximity : 0;

  // Weighted combination across dimensions
  const baseScore =
    0.4 * errScore +
    0.2 * modScore +
    0.2 * trigScore +
    0.15 * symScore +
    0.05 * timeProximity;

  // Normalize slightly when no error_signature exists on either side (e.g. non-crash UI/perf issues)
  const hasAnyErr = Boolean(source.signals.error_signature || candSignals.error_signature);
  const adjustedScore = !hasAnyErr
    ? Math.min(1, baseScore / 0.6)
    : Math.min(1, baseScore);

  const score = Number((contentSignalMax <= 0.05 ? 0 : adjustedScore).toFixed(4));
  const dims: DedupeDimensionScores = {
    error_signature: errScore,
    module_area: modScore,
    trigger_path: trigScore,
    symptom_keywords: symScore,
    time_proximity: timeProximity,
  };
  const classification = classifyDedupeScore(score, dims);

  const reasons: string[] = [];
  if (errScore >= 0.7) reasons.push(`error_signature match (${errScore.toFixed(2)})`);
  if (modScore >= 0.5) reasons.push(`module_area match (${modScore.toFixed(2)})`);
  if (trigScore >= 0.5) reasons.push(`trigger_path match (${trigScore.toFixed(2)})`);
  if (symScore >= 0.35) reasons.push(`symptom_keywords overlap (${symScore.toFixed(2)})`);
  if (reasons.length === 0 && score > 0) {
    reasons.push(`minor textual overlap (score=${score.toFixed(2)})`);
  }

  return {
    target_type: candidate.target_type,
    target_id: candidate.target_id,
    target_key: candidate.target_key,
    title: candidate.title,
    status: candidate.status,
    score,
    classification,
    matched_dimensions: dims,
    reasons,
    created_at: candidate.created_at,
  };
}
