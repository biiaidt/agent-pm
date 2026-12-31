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

// --- APM-54: Project Audit Policy, Impact Scope Coverage, Host Screenshot & Auditor Verification ---

export const TranscriptVerificationModeSchema = z.enum([
  'strict',
  'allow_cross_host_summary',
  'warn_if_unavailable',
]);
export type TranscriptVerificationMode = z.infer<typeof TranscriptVerificationModeSchema>;

export const ProjectAuditPolicySchema = z.object({
  require_native_host_screenshots: z.boolean().default(false),
  allowed_web_repos: z.array(z.string().trim().min(1).max(160)).max(100).default([]),
  allowed_web_paths: z.array(z.string().trim().min(1).max(240)).max(100).default([]),
  require_impact_scope_coverage: z.boolean().default(false),
  transcript_verification_mode: TranscriptVerificationModeSchema.default('strict'),
});
export type ProjectAuditPolicy = z.infer<typeof ProjectAuditPolicySchema>;

export const ProjectAuditPolicyInputSchema = z.object({
  require_native_host_screenshots: z.boolean().optional(),
  allowed_web_repos: z.array(z.string().trim().min(1).max(160)).max(100).optional(),
  allowed_web_paths: z.array(z.string().trim().min(1).max(240)).max(100).optional(),
  require_impact_scope_coverage: z.boolean().optional(),
  transcript_verification_mode: TranscriptVerificationModeSchema.optional(),
});
export type ProjectAuditPolicyInput = z.infer<typeof ProjectAuditPolicyInputSchema>;

export const DEFAULT_PROJECT_AUDIT_POLICY: ProjectAuditPolicy = {
  require_native_host_screenshots: false,
  allowed_web_repos: [],
  allowed_web_paths: [],
  require_impact_scope_coverage: false,
  transcript_verification_mode: 'strict',
};

export function normalizeProjectAuditPolicy(
  raw: unknown,
  base: ProjectAuditPolicy = DEFAULT_PROJECT_AUDIT_POLICY,
): ProjectAuditPolicy {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ...base,
      allowed_web_repos: [...base.allowed_web_repos],
      allowed_web_paths: [...base.allowed_web_paths],
    };
  }
  const parsed = ProjectAuditPolicyInputSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ...base,
      allowed_web_repos: [...base.allowed_web_repos],
      allowed_web_paths: [...base.allowed_web_paths],
    };
  }
  return {
    require_native_host_screenshots:
      parsed.data.require_native_host_screenshots ?? base.require_native_host_screenshots,
    allowed_web_repos:
      parsed.data.allowed_web_repos !== undefined
        ? [...parsed.data.allowed_web_repos]
        : [...base.allowed_web_repos],
    allowed_web_paths:
      parsed.data.allowed_web_paths !== undefined
        ? [...parsed.data.allowed_web_paths]
        : [...base.allowed_web_paths],
    require_impact_scope_coverage:
      parsed.data.require_impact_scope_coverage ?? base.require_impact_scope_coverage,
    transcript_verification_mode:
      parsed.data.transcript_verification_mode ?? base.transcript_verification_mode,
  };
}

export const ImpactScopeItemSchema = z.object({
  area: z.string().trim().min(1).max(200),
  entry_point: z.string().trim().min(1).max(300).optional(),
  state_or_flow: z.string().trim().min(1).max(300).optional(),
  test_case: z.string().trim().min(1).max(500).optional(),
  status: z.enum(['verified', 'failed', 'untested', 'mock_only', 'manual_required']),
  actual_result: z.string().trim().max(2000).optional(),
  evidence_refs: z.array(z.string().trim().min(1).max(300)).default([]),
  risk_level: z.enum(['high', 'medium', 'low']).default('medium'),
});
export type ImpactScopeItem = z.infer<typeof ImpactScopeItemSchema>;

export const ImpactScopeCoverageSchema = z.object({
  affected_areas: z.array(z.string().trim().min(1).max(200)).max(100).default([]),
  related_cases: z.array(ImpactScopeItemSchema).max(100).default([]),
  verified_items: z.array(z.string().trim().min(1).max(300)).max(100).default([]),
  uncovered_risks: z.array(z.string().trim().min(1).max(500)).max(50).default([]),
  notes: z.string().trim().max(3000).optional(),
});
export type ImpactScopeCoverage = z.infer<typeof ImpactScopeCoverageSchema>;

export const AuditorEvidenceSummarySchema = z.object({
  tool_call_count: z.number().int().min(0).max(100000),
  image_read_count: z.number().int().min(0).max(100000).default(0),
  inspected_artifact_ids: z.array(z.string().trim().min(1).max(200)).max(200).default([]),
  transcript_host: z.string().trim().min(1).max(120).optional(),
  transcript_path_redacted: z.string().trim().min(1).max(500).optional(),
  notes: z.string().trim().max(2000).optional(),
});
export type AuditorEvidenceSummary = z.infer<typeof AuditorEvidenceSummarySchema>;

export interface HostScreenshotCheckResult {
  applicable: boolean;
  whitelisted_web: boolean;
  whitelisted_reason: string | null;
  fake_host_detected: boolean;
  matched_signals: string[];
  native_host_evidence_present: boolean;
  native_host_signals: string[];
  allowed_to_pass: boolean;
  blocking_reasons: string[];
  warnings: string[];
  remediation: string[];
}

export interface ImpactScopeCoverageCheckResult {
  status: 'complete' | 'partial' | 'missing';
  covered_count: number;
  total_count: number;
  missing_items: string[];
  uncovered_risks: string[];
  mock_only_items: string[];
  allowed_to_pass: boolean;
  blocking_reasons: string[];
  warnings: string[];
  remediation: string[];
}

export type AuditorVerificationSource =
  | 'local_transcript'
  | 'cross_host_summary'
  | 'unavailable'
  | 'not_provided'
  | 'invalid_id';

export interface AuditorVerificationResult {
  auditor_conversation_id: string | null;
  transcript_found: boolean;
  tool_call_count: number;
  image_read_count: number;
  self_audit_conflict: boolean;
  source: AuditorVerificationSource;
  requires_image_inspection: boolean;
  screenshot_artifact_count: number;
  allowed_to_pass: boolean;
  error_code: string | null;
  tool_names_sample: string[];
  inspected_artifact_ids: string[];
  transcript_format: 'antigravity' | 'codex' | 'generic' | null;
  blocking_reasons: string[];
  warnings: string[];
  remediation: string[];
}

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

// --- APM-54: Host Screenshot Anti-Cheat & Impact Scope Coverage Evaluators ---

const DESKTOP_CAPABILITY_KEYWORDS = new Set([
  'desktop-ui',
  'windows-desktop',
  'native-desktop',
  'sciter',
  'win32-gui',
  'win32-ui',
  'electron-desktop',
  'macos-desktop',
  'qt-ui',
  'native-host',
]);

const WEB_CAPABILITY_KEYWORDS = new Set([
  'web',
  'web-ui',
  'frontend',
  'browser',
  'h5',
]);

const DEFAULT_ALLOWED_WEB_REPOS = new Set([
  'web_pay_page',
  'web_home_page',
  'ruoyi-vue',
  'word-atlas-web',
]);

const DEFAULT_CONDITIONAL_WEB_REPOS = new Set([
  'word-atlas',
  'agent-pm',
]);

const DEFAULT_ALLOWED_WEB_PATH_FRAGMENTS = [
  'web_pay_page',
  'web_home_page',
  'ruoyi-vue',
  'packages/web/',
  '/web/',
  'web/src/',
  'word-atlas/web',
  'word-atlas/packages/web',
  'frontend/',
];

const FAKE_HOST_SIGNAL_PATTERNS: ReadonlyArray<{ id: string; pattern: RegExp }> = [
  {
    id: 'chrome_headless',
    pattern: /\b(?:chrome[\s_-]*headless|headless[\s_-]*chrome|headless[\s_-]*chromium|--headless(?:=new)?)\b/gi,
  },
  {
    id: 'vite_preview',
    pattern: /\b(?:vite[\s_-]*preview|vite[\s_-]*dev[\s_-]*server)\b/gi,
  },
  {
    id: 'playwright_mock',
    pattern: /\b(?:playwright[\s_-]*mock|mock[\s_-]*playwright|playwright[\s_-]*stub|mocked[\s_-]*browser)\b/gi,
  },
  {
    id: 'ssr_html_mock',
    pattern: /\b(?:ssr[\s_-]*html[\s_-]*mock|static[\s_-]*html[\s_-]*mock|mock[\s_-]*html[\s_-]*render|standalone[\s_-]*html[\s_-]*mock)\b/gi,
  },
  {
    id: 'mock_browser',
    pattern: /\b(?:mock[\s_-]*browser|fake[\s_-]*browser|simulated[\s_-]*webview|browser[\s_-]*emulation)\b/gi,
  },
  {
    id: 'puppeteer_headless',
    pattern: /\b(?:puppeteer[\s_-]*headless|headless[\s_-]*browser)\b/gi,
  },
];

const NEGATION_PREFIX_PATTERN = /(?:without|not|no|non-|禁用|未使用|并非|不是|非)\s*$/i;

const NATIVE_HOST_EVIDENCE_PATTERNS: ReadonlyArray<{ id: string; pattern: RegExp }> = [
  { id: 'sciter_host', pattern: /\bsciter(?:\.dll|[\s_-]*(?:host|window|app|runtime|capture))?\b/i },
  { id: 'webview2_host', pattern: /\bwebview2[\s_-]*(?:host|window|runtime|app)\b/i },
  {
    id: 'exe_launch',
    pattern: /(?:launch(?:ed)?|start(?:ed|-process)?|run(?:ning)?|attach(?:ed)?|启动|运行|拉起)[^\n]{0,40}\b[a-z0-9._-]+\.exe\b/i,
  },
  { id: 'electron_native', pattern: /\belectron[\s_-]*(?:app|window|host|main[\s_-]*process)\b/i },
  { id: 'native_host', pattern: /\b(?:native[\s_-]*host|desktop[\s_-]*host|real[\s_-]*host)\b/i },
  { id: 'win32_automation', pattern: /\b(?:win32[\s_-]*window|hwnd|uiautomation|pywinauto|windows[\s_-]*vm|real[\s_-]*vm)\b/i },
  {
    id: 'zh_native_host',
    pattern: /(?:真实桌面宿主|桌面宿主截屏|实机宿主|真机截屏|真机实测|真机窗口|桌面客户端实测|真实客户端窗口|客户端进程截屏)/,
  },
];

const NATIVE_ARTIFACT_FILENAME_PATTERN =
  /(?:^|[\/\\_-])(?:native|desktop[-_]?host|sciter|win[-_]?vm|real[-_]?host|client[-_]?window|exe[-_]?host|hwnd)(?:[\/\\._-]|$)/i;

function hasUnnegatedMatch(text: string, pattern: RegExp): boolean {
  const re = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const start = Math.max(0, match.index - 16);
    const prefix = text.slice(start, match.index);
    if (!NEGATION_PREFIX_PATTERN.test(prefix)) {
      return true;
    }
  }
  return false;
}

export interface EvaluateHostScreenshotCheckInput {
  auditPolicy?: ProjectAuditPolicy | null;
  task: {
    title?: string;
    required_capabilities?: readonly string[];
    target_repos?: readonly string[];
  };
  report?: {
    summary?: string;
    verification_tier?: VerificationTier | null;
    verification_notes?: string;
    requirement_matrix?: ReadonlyArray<{
      test_case?: string;
      result?: string;
      evidence_refs?: readonly string[];
    }>;
    test_results?: ReadonlyArray<{
      level?: string;
      name?: string;
      command?: string;
      exit_code?: number;
      failed_count?: number;
      summary?: string;
      evidence_refs?: readonly string[];
    }>;
    implementation_diffs?: ReadonlyArray<{
      summary?: string;
      reason?: string;
      impact?: string;
    }>;
    diff_summary?: {
      repos?: ReadonlyArray<{
        repo?: string;
        changed_files?: readonly string[];
      }>;
    };
    impact_scope_coverage?: ImpactScopeCoverage;
  } | null;
  auditVerificationTier?: VerificationTier | null;
  artifacts?: ReadonlyArray<{
    id?: string;
    kind?: string;
    filename?: string;
    mime_type?: string;
  }>;
}

export function evaluateHostScreenshotCheck(
  input: EvaluateHostScreenshotCheckInput,
): HostScreenshotCheckResult {
  const policy = normalizeProjectAuditPolicy(input.auditPolicy);
  const caps = (input.task.required_capabilities ?? []).map((c) => c.trim().toLowerCase());
  const hasDesktopCap = caps.some((c) => DESKTOP_CAPABILITY_KEYWORDS.has(c));
  const hasWebCap = caps.some((c) => WEB_CAPABILITY_KEYWORDS.has(c));
  const effectiveTier = input.auditVerificationTier ?? input.report?.verification_tier ?? null;

  const diffRepos = input.report?.diff_summary?.repos ?? [];
  const allRepos = Array.from(
    new Set(
      [
        ...(input.task.target_repos ?? []),
        ...diffRepos.map((r) => r.repo ?? ''),
      ]
        .map((r) => r.trim().toLowerCase())
        .filter(Boolean),
    ),
  );
  const changedFiles = diffRepos
    .flatMap((r) => r.changed_files ?? [])
    .map((f) => f.replace(/\\/g, '/').toLowerCase());

  const allowedWebRepos = new Set<string>([
    ...DEFAULT_ALLOWED_WEB_REPOS,
    ...policy.allowed_web_repos.map((r) => r.trim().toLowerCase()).filter(Boolean),
  ]);
  const allowedWebPaths = [
    ...DEFAULT_ALLOWED_WEB_PATH_FRAGMENTS,
    ...policy.allowed_web_paths.map((p) => p.replace(/\\/g, '/').trim().toLowerCase()).filter(Boolean),
  ];

  const repoMatchesAllowedWeb = (repo: string): boolean => {
    if (allowedWebRepos.has(repo)) return true;
    for (const allowed of allowedWebRepos) {
      if (repo === allowed || repo.endsWith(`/${allowed}`)) {
        return true;
      }
    }
    return false;
  };

  const pathMatchesAllowedWeb = (filePath: string): boolean =>
    allowedWebPaths.some((frag) => filePath.includes(frag));

  const titleLooksWeb = Boolean(
    input.task.title &&
      /(?:\[(?:web|h5|frontend)\]|web\s*端|web\s*页面|web\s*控制台|word-atlas\s*web)/i.test(
        input.task.title,
      ),
  );

  let whitelistedWeb = false;
  let whitelistedReason: string | null = null;

  if (!hasDesktopCap) {
    if (allRepos.length > 0 && allRepos.every(repoMatchesAllowedWeb)) {
      whitelistedWeb = true;
      whitelistedReason = `Target repo(s) [${allRepos.join(', ')}] match allowed_web_repos`;
    } else if (
      allRepos.length > 0 &&
      allRepos.every(
        (r) => repoMatchesAllowedWeb(r) || DEFAULT_CONDITIONAL_WEB_REPOS.has(r),
      ) &&
      (hasWebCap ||
        titleLooksWeb ||
        (changedFiles.length > 0 && changedFiles.every(pathMatchesAllowedWeb)))
    ) {
      whitelistedWeb = true;
      whitelistedReason = `Independent web surface in [${allRepos.join(', ')}] is whitelisted for browser verification`;
    } else if (
      changedFiles.length > 0 &&
      changedFiles.every(pathMatchesAllowedWeb)
    ) {
      whitelistedWeb = true;
      whitelistedReason = 'All changed files match allowed_web_paths';
    }
  }

  const policyOrDesktopActive = policy.require_native_host_screenshots || hasDesktopCap;
  const claimsLiveUi = effectiveTier === 'live-ui-verified';
  const applicable = policyOrDesktopActive && !whitelistedWeb && claimsLiveUi;

  if (!applicable) {
    return {
      applicable: false,
      whitelisted_web: whitelistedWeb,
      whitelisted_reason: whitelistedReason,
      fake_host_detected: false,
      matched_signals: [],
      native_host_evidence_present: false,
      native_host_signals: [],
      allowed_to_pass: true,
      blocking_reasons: [],
      warnings: [],
      remediation: [],
    };
  }

  const report = input.report;
  const scanChunks: string[] = [];
  if (report?.summary) scanChunks.push(report.summary);
  if (report?.verification_notes) scanChunks.push(report.verification_notes);
  for (const req of report?.requirement_matrix ?? []) {
    if (req.test_case) scanChunks.push(req.test_case);
    if (req.result) scanChunks.push(req.result);
    if (req.evidence_refs) scanChunks.push(req.evidence_refs.join(' '));
  }
  for (const test of report?.test_results ?? []) {
    if (test.name) scanChunks.push(test.name);
    if (test.command) scanChunks.push(test.command);
    if (test.summary) scanChunks.push(test.summary);
    if (test.evidence_refs) scanChunks.push(test.evidence_refs.join(' '));
  }
  for (const diff of report?.implementation_diffs ?? []) {
    if (diff.summary) scanChunks.push(diff.summary);
    if (diff.reason) scanChunks.push(diff.reason);
    if (diff.impact) scanChunks.push(diff.impact);
  }
  if (report?.impact_scope_coverage) {
    if (report.impact_scope_coverage.notes) scanChunks.push(report.impact_scope_coverage.notes);
    for (const item of report.impact_scope_coverage.related_cases ?? []) {
      if (item.test_case) scanChunks.push(item.test_case);
      if (item.actual_result) scanChunks.push(item.actual_result);
      if (item.evidence_refs) scanChunks.push(item.evidence_refs.join(' '));
    }
  }
  for (const art of input.artifacts ?? []) {
    if (art.filename) scanChunks.push(art.filename);
  }

  const combinedText = scanChunks.join('\n');
  const matchedSignals: string[] = [];
  for (const { id, pattern } of FAKE_HOST_SIGNAL_PATTERNS) {
    if (hasUnnegatedMatch(combinedText, pattern)) {
      matchedSignals.push(id);
    }
  }

  // Scan strictly runtime/verification chunks (never build_results) for real native desktop host evidence
  const nativeChunks: string[] = [];
  if (report?.verification_notes) nativeChunks.push(report.verification_notes);
  for (const test of report?.test_results ?? []) {
    const failed =
      (typeof test.exit_code === 'number' && test.exit_code !== 0) ||
      (typeof test.failed_count === 'number' && test.failed_count > 0);
    if (test.level === 'L2_runtime' && !failed) {
      if (test.name) nativeChunks.push(test.name);
      if (test.command) nativeChunks.push(test.command);
      if (test.summary) nativeChunks.push(test.summary);
    }
  }
  for (const req of report?.requirement_matrix ?? []) {
    if (req.test_case) nativeChunks.push(req.test_case);
    if (req.result) nativeChunks.push(req.result);
  }
  for (const item of report?.impact_scope_coverage?.related_cases ?? []) {
    if (item.status === 'verified') {
      if (item.test_case) nativeChunks.push(item.test_case);
      if (item.actual_result) nativeChunks.push(item.actual_result);
    }
  }
  const nativeText = nativeChunks.join('\n');
  const nativeHostSignals: string[] = [];
  for (const { id, pattern } of NATIVE_HOST_EVIDENCE_PATTERNS) {
    if (pattern.test(nativeText)) {
      nativeHostSignals.push(id);
    }
  }
  const hasRuntimeNativeEvidence = nativeHostSignals.length > 0;
  for (const art of input.artifacts ?? []) {
    if (
      art.filename &&
      (art.kind === 'screenshot' || /\.(?:png|jpe?g|webp|gif)$/i.test(art.filename)) &&
      NATIVE_ARTIFACT_FILENAME_PATTERN.test(art.filename)
    ) {
      if (!nativeHostSignals.includes('native_screenshot_artifact')) {
        nativeHostSignals.push('native_screenshot_artifact');
      }
    }
  }

  const fakeHostDetected = matchedSignals.length > 0;
  // A screenshot filename alone must never satisfy native_host_evidence_present (anti-spoofing)
  const nativeHostEvidencePresent = hasRuntimeNativeEvidence;
  const blockingReasons: string[] = [];
  const warnings: string[] = [];
  const remediation: string[] = [];

  if (fakeHostDetected && !nativeHostEvidencePresent) {
    blockingReasons.push(
      `Desktop/native UI task claimed "live-ui-verified" using simulated/headless browser evidence [${matchedSignals.join(', ')}] without real native desktop host verification evidence.`,
    );
    remediation.push(
      'Run the actual desktop client/native host (e.g. compiled .exe / Sciter / Electron / VM window), capture real host screenshots, upload them as kind="screenshot" artifacts, and document the real L2_runtime host execution in test_results.',
    );
    remediation.push(
      'If this task truly targets an independent web repo/path, add its repo/path to project audit_policy.allowed_web_repos or allowed_web_paths.',
    );
  } else if (fakeHostDetected && nativeHostEvidencePresent) {
    warnings.push(
      `Headless/mock browser signals [${matchedSignals.join(', ')}] were mentioned alongside native host evidence [${nativeHostSignals.join(', ')}]; confirm uploaded screenshots were captured from the real native desktop host.`,
    );
  }

  return {
    applicable: true,
    whitelisted_web: false,
    whitelisted_reason: null,
    fake_host_detected: fakeHostDetected,
    matched_signals: matchedSignals,
    native_host_evidence_present: nativeHostEvidencePresent,
    native_host_signals: nativeHostSignals,
    allowed_to_pass: blockingReasons.length === 0,
    blocking_reasons: blockingReasons,
    warnings,
    remediation,
  };
}

export interface EvaluateImpactScopeCoverageInput {
  auditPolicy?: ProjectAuditPolicy | null;
  report?: {
    verification_tier?: VerificationTier | null;
    impact_scope_coverage?: ImpactScopeCoverage;
  } | null;
  auditVerificationTier?: VerificationTier | null;
}

export function evaluateImpactScopeCoverage(
  input: EvaluateImpactScopeCoverageInput,
): ImpactScopeCoverageCheckResult {
  const policy = normalizeProjectAuditPolicy(input.auditPolicy);
  const coverage = input.report?.impact_scope_coverage;
  const effectiveTier = input.auditVerificationTier ?? input.report?.verification_tier ?? null;
  const strictRequired = policy.require_impact_scope_coverage;
  const claimsLiveUi = effectiveTier === 'live-ui-verified';

  const blockingReasons: string[] = [];
  const warnings: string[] = [];
  const remediation: string[] = [];

  const isEmpty =
    !coverage ||
    ((coverage.affected_areas?.length ?? 0) === 0 &&
      (coverage.related_cases?.length ?? 0) === 0 &&
      (coverage.verified_items?.length ?? 0) === 0 &&
      (coverage.uncovered_risks?.length ?? 0) === 0);

  if (isEmpty) {
    if (strictRequired) {
      blockingReasons.push(
        'Project audit_policy.require_impact_scope_coverage is enabled, but run report omitted impact_scope_coverage.',
      );
      remediation.push(
        'Provide impact_scope_coverage with affected_areas, related_cases (actual execution results), and verified_items covering all areas impacted by your changes.',
      );
    } else {
      warnings.push(
        'Run report omitted impact_scope_coverage; provide affected_areas and related_cases to document real testing across the full modification impact scope.',
      );
    }
    return {
      status: 'missing',
      covered_count: 0,
      total_count: 0,
      missing_items: ['impact_scope_coverage not provided'],
      uncovered_risks: [],
      mock_only_items: [],
      allowed_to_pass: blockingReasons.length === 0,
      blocking_reasons: blockingReasons,
      warnings,
      remediation,
    };
  }

  const affectedAreas = coverage.affected_areas ?? [];
  const relatedCases = coverage.related_cases ?? [];
  const verifiedItems = coverage.verified_items ?? [];
  const uncoveredRisks = coverage.uncovered_risks ?? [];

  const missingItems: string[] = [];
  const mockOnlyItems: string[] = [];
  const failedItems: string[] = [];
  const highRiskUncovered: string[] = [];

  let totalCount = 0;
  let coveredCount = 0;

  if (relatedCases.length > 0) {
    totalCount = relatedCases.length;
    for (const item of relatedCases) {
      const label = item.entry_point ? `${item.area} (${item.entry_point})` : item.area;
      if (item.status === 'verified') {
        coveredCount += 1;
      } else if (item.status === 'failed') {
        failedItems.push(label);
        missingItems.push(`${label}: failed`);
      } else if (item.status === 'mock_only') {
        mockOnlyItems.push(label);
        missingItems.push(`${label}: mock_only`);
        if (item.risk_level === 'high') {
          highRiskUncovered.push(`${label} (high-risk mock_only)`);
        }
      } else if (item.status === 'untested') {
        missingItems.push(`${label}: untested`);
        if (item.risk_level === 'high') {
          highRiskUncovered.push(`${label} (high-risk untested)`);
        }
      } else if (item.status === 'manual_required') {
        missingItems.push(`${label}: manual_required`);
      }
    }
  } else {
    totalCount = Math.max(affectedAreas.length, verifiedItems.length);
    coveredCount = Math.min(verifiedItems.length, totalCount);
    if (verifiedItems.length < affectedAreas.length) {
      const verifiedLower = new Set(verifiedItems.map((v) => v.toLowerCase()));
      for (const area of affectedAreas) {
        if (!verifiedLower.has(area.toLowerCase())) {
          missingItems.push(`${area}: not listed in verified_items`);
        }
      }
    }
  }

  let status: 'complete' | 'partial' | 'missing';
  if (totalCount === 0) {
    status = 'missing';
  } else if (
    coveredCount === totalCount &&
    missingItems.length === 0 &&
    uncoveredRisks.length === 0 &&
    mockOnlyItems.length === 0
  ) {
    status = 'complete';
  } else {
    status = 'partial';
  }

  if (failedItems.length > 0) {
    blockingReasons.push(
      `Impact scope coverage contains failed related case(s): [${failedItems.join(', ')}].`,
    );
    remediation.push('Fix all failing impacted areas and re-run real tests until status is "verified".');
  }

  if (totalCount > 0 && mockOnlyItems.length === totalCount && (claimsLiveUi || strictRequired)) {
    blockingReasons.push(
      `Impact scope coverage relies exclusively on single-point mock_only checks [${mockOnlyItems.join(', ')}] with zero real end-to-end/runtime verifications.`,
    );
    remediation.push(
      'Replace mock_only coverage with real runtime/UI tests across all impacted entry points and states.',
    );
  }

  if (highRiskUncovered.length > 0 && (claimsLiveUi || strictRequired)) {
    blockingReasons.push(
      `High-risk impacted areas lack real test verification: [${highRiskUncovered.join(', ')}].`,
    );
    remediation.push(
      'Execute real verification for every high-risk impacted area and record concrete actual_result and evidence_refs.',
    );
  }

  if (uncoveredRisks.length > 0 && (claimsLiveUi || strictRequired)) {
    blockingReasons.push(
      `Run report explicitly declares uncovered impact risks: [${uncoveredRisks.join('; ')}].`,
    );
    remediation.push(
      'Verify and close all declared uncovered_risks before claiming live-ui-verified or passing audit.',
    );
  }

  if (strictRequired && status !== 'complete' && blockingReasons.length === 0) {
    blockingReasons.push(
      `Project requires complete impact_scope_coverage, but coverage is "${status}" (${coveredCount}/${totalCount}; missing: ${missingItems.join(', ') || 'none'}).`,
    );
    remediation.push(
      'Ensure every affected area has a verified related_cases entry or verified_items record with zero uncovered_risks.',
    );
  }

  if (status === 'partial' && blockingReasons.length === 0) {
    warnings.push(
      `Impact scope coverage is partial (${coveredCount}/${totalCount}): ${missingItems.concat(uncoveredRisks).join('; ')}.`,
    );
  }

  return {
    status,
    covered_count: coveredCount,
    total_count: totalCount,
    missing_items: missingItems,
    uncovered_risks: uncoveredRisks,
    mock_only_items: mockOnlyItems,
    allowed_to_pass: blockingReasons.length === 0,
    blocking_reasons: blockingReasons,
    warnings,
    remediation,
  };
}
