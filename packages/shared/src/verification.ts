import { z } from 'zod';
import type {
  MeasurementCheckDTO,
  MeasurementClaim,
  MeasurementSpec,
} from './measurements.js';

export const VerificationTierSchema = z.enum([
  'live-ui-verified',
  'unit-test-verified',
  'type-check-only',
  'verifier-blocked',
  'verifier-failed',
]);
export type VerificationTier = z.infer<typeof VerificationTierSchema>;

export const VERIFICATION_TIERS = VerificationTierSchema.options;

const UI_CAPABILITY_KEYWORDS = new Set([
  'ui',
  'web',
  'web-ui',
  'frontend',
  'browser',
  'playwright',
  'e2e-ui',
  'ios',
  'android',
  'flutter',
  'mobile-ui',
  'desktop-ui',
  'gui',
]);

const UI_FILE_EXT_PATTERN = /\.(?:tsx|jsx|vue|svelte|css|scss|less|html|dart|storyboard|xib)$/i;
const UI_FILE_DIR_PATTERN = /(?:^|\/)(?:packages\/web|web\/src|frontend|client\/src|src\/ui|src\/components|src\/pages)\//i;
const UI_TITLE_TAG_PATTERN =
  /(?:\[(?:web|ui|frontend|h5|ios|android|flutter|desktop-ui)\]|\b(?:web\s+ui|ui\s+page|frontend\s+ui)\b|前端页面|UI\s*页面|界面交互)/i;

export interface UiTaskDetectionInput {
  title?: string;
  required_capabilities?: readonly string[];
  target_repos?: readonly string[];
  changed_files?: readonly string[];
}

/**
 * Structurally detects whether a task modifies or targets a UI surface.
 * Intentionally avoids loose prose matching on descriptions to prevent false positives
 * on backend/control-plane tasks that merely discuss UI verification rules.
 */
export function isUiTask(input: UiTaskDetectionInput): boolean {
  if (input.required_capabilities) {
    for (const cap of input.required_capabilities) {
      if (UI_CAPABILITY_KEYWORDS.has(cap.trim().toLowerCase())) {
        return true;
      }
    }
  }

  if (input.changed_files) {
    for (const file of input.changed_files) {
      const norm = file.replace(/\\/g, '/');
      if (UI_FILE_EXT_PATTERN.test(norm) || UI_FILE_DIR_PATTERN.test(norm)) {
        return true;
      }
    }
  }

  if (input.title && UI_TITLE_TAG_PATTERN.test(input.title)) {
    return true;
  }

  return false;
}

export interface VerificationGateTestSummary {
  level?: string;
  exit_code?: number;
  failed_count?: number;
}

export interface EvaluateVerificationGateInput {
  decision?: 'pass' | 'retry' | 'reject_fabrication' | 'block';
  task: {
    title?: string;
    required_capabilities?: readonly string[];
    target_repos?: readonly string[];
    measurements_spec?: readonly MeasurementSpec[];
  };
  report?: {
    verification_tier?: VerificationTier | null;
    measurements_claims?: readonly MeasurementClaim[];
    test_results?: readonly VerificationGateTestSummary[];
    diff_summary?: {
      repos?: ReadonlyArray<{ changed_files?: readonly string[] }>;
    };
  } | null;
  auditVerificationTier?: VerificationTier | null;
  measurementChecks?: readonly MeasurementCheckDTO[];
}

export interface VerificationGateResult {
  allowed_to_pass: boolean;
  effective_tier: VerificationTier | null;
  is_ui_task: boolean;
  blocking_reasons: string[];
  warnings: string[];
  unmet_measurement_checks: Array<{ name: string; outcome: string; detail?: string }>;
}

const FAILING_MEASUREMENT_OUTCOMES = new Set([
  'value-mismatch',
  'claim-missing',
  'command-failed',
  'parse-failed',
]);

/**
 * Evaluates whether a run satisfies APM-20 verification-tier and measurement-reconciliation
 * anti-disguise gates before an audit can issue `decision: "pass"`.
 *
 * Legacy runs (no verification_tier and no measurements_spec/checks) remain backward-compatible
 * (`allowed_to_pass: true`).
 */
export function evaluateVerificationGate(
  input: EvaluateVerificationGateInput,
): VerificationGateResult {
  const changedFiles =
    input.report?.diff_summary?.repos?.flatMap((r) => r.changed_files ?? []) ?? [];
  const uiTask = isUiTask({
    title: input.task.title,
    required_capabilities: input.task.required_capabilities,
    target_repos: input.task.target_repos,
    changed_files: changedFiles,
  });

  const reportTier = input.report?.verification_tier ?? null;
  const auditTier = input.auditVerificationTier ?? null;
  const effectiveTier: VerificationTier | null = auditTier ?? reportTier;

  const blockingReasons: string[] = [];
  const warnings: string[] = [];
  const unmetChecks: Array<{ name: string; outcome: string; detail?: string }> = [];

  // 1. Check persisted measurement_checks for failures
  const checks = input.measurementChecks ?? [];
  const checkedNames = new Set<string>();
  for (const check of checks) {
    checkedNames.add(check.name);
    if (FAILING_MEASUREMENT_OUTCOMES.has(check.outcome)) {
      unmetChecks.push({
        name: check.name,
        outcome: check.outcome,
        detail: check.detail,
      });
    }
  }

  // 2. Check task.measurements_spec for missing claims even if measurement_checks weren't recorded yet
  const specs = input.task.measurements_spec ?? [];
  const claims = input.report?.measurements_claims ?? [];
  const claimNames = new Set(claims.map((c) => c.name.trim()));
  for (const spec of specs) {
    if (!checkedNames.has(spec.name)) {
      if (!claimNames.has(spec.name.trim())) {
        unmetChecks.push({
          name: spec.name,
          outcome: 'claim-missing',
          detail: `Task declared measurement "${spec.name}" but run report omitted a matching claim`,
        });
      } else {
        warnings.push(
          `Measurement "${spec.name}" was claimed by worker but has not been independently re-checked via measurement_checks yet.`,
        );
      }
    }
  }

  if (unmetChecks.length > 0) {
    const summary = unmetChecks.map((u) => `${u.name}=${u.outcome}`).join(', ');
    blockingReasons.push(
      `Measurement reconciliation failed (${summary}): cannot pass audit until all measurements match.`,
    );
  }

  // 3. Five-tier verification_tier gates & anti-disguise checks
  if (effectiveTier === 'verifier-failed') {
    blockingReasons.push(
      'verification_tier is "verifier-failed": failed verification cannot pass audit.',
    );
  } else if (effectiveTier === 'verifier-blocked') {
    blockingReasons.push(
      'verification_tier is "verifier-blocked": environment/tooling block prevented real verification; cannot pass audit.',
    );
  }

  // Anti-disguise: report claims type-check-only while actual test_results contain failures
  if (reportTier === 'type-check-only' && input.report?.test_results) {
    const hasFailedTest = input.report.test_results.some(
      (t) =>
        (typeof t.exit_code === 'number' && t.exit_code !== 0) ||
        (typeof t.failed_count === 'number' && t.failed_count > 0),
    );
    if (hasFailedTest) {
      blockingReasons.push(
        'Disguised verification detected: run reported "type-check-only" despite failing test_results (must report "verifier-failed" or "verifier-blocked").',
      );
    }
  }

  // Anti-disguise: UI task requires live-ui-verified; explicitly block type-check-only / verifier-blocked
  if (uiTask) {
    if (effectiveTier === 'type-check-only') {
      blockingReasons.push(
        'UI task cannot pass with verification_tier "type-check-only": live UI verification ("live-ui-verified") is required.',
      );
    } else if (effectiveTier === 'unit-test-verified') {
      warnings.push(
        'UI task reported "unit-test-verified" without "live-ui-verified": verify real UI screenshots/runtime evidence before approving.',
      );
    } else if (effectiveTier === null) {
      warnings.push(
        'UI task omitted verification_tier (legacy mode): prefer explicit "live-ui-verified" with uploaded UI screenshots.',
      );
    }
  } else if (effectiveTier === 'type-check-only') {
    warnings.push(
      'Run reported "type-check-only" without unit or runtime tests; confirm no runtime verification was skipped.',
    );
  }

  // If audit tries to upgrade a worker's verifier-blocked/verifier-failed report to pass without explanation
  if (
    (reportTier === 'verifier-blocked' || reportTier === 'verifier-failed') &&
    auditTier &&
    auditTier !== reportTier
  ) {
    blockingReasons.push(
      `Cannot disguise worker report verification_tier "${reportTier}" as "${auditTier}" to pass audit.`,
    );
  }

  return {
    allowed_to_pass: blockingReasons.length === 0,
    effective_tier: effectiveTier,
    is_ui_task: uiTask,
    blocking_reasons: blockingReasons,
    warnings,
    unmet_measurement_checks: unmetChecks,
  };
}
