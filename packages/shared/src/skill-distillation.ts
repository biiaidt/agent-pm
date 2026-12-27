import { z } from 'zod';
import type { RedactionReason } from './redaction.js';

// --- Skill Distillation Constants (APM-41) ---

export const SKILL_DISTILLATION_DEFAULT_WINDOW_TASKS = 15;
export const SKILL_DISTILLATION_DEFAULT_WINDOW_DAYS = 14;
export const SKILL_DISTILLATION_DEFAULT_COOLDOWN_DAYS = 14;
export const SKILL_DISTILLATION_MIN_DISTINCT_TASKS = 2;
export const SKILL_DISTILLATION_SNAPSHOT_SUMMARY_LIMIT = 8;
export const SKILL_CANDIDATE_TAG = 'skill-candidate';

// --- Enums & Schemas ---

export const SkillDistillationSignalTypeSchema = z.enum([
  'repeated_script',
  'repeated_command',
  'worker_proposal',
]);
export type SkillDistillationSignalType = z.infer<typeof SkillDistillationSignalTypeSchema>;

export const SkillDistillationStatusSchema = z.enum([
  'pending',
  'approved',
  'rejected',
  'ignored',
]);
export type SkillDistillationStatus = z.infer<typeof SkillDistillationStatusSchema>;

export const SkillDistillationStatusFilterSchema = z.enum([
  'pending',
  'approved',
  'rejected',
  'ignored',
  'all',
]);
export type SkillDistillationStatusFilter = z.infer<typeof SkillDistillationStatusFilterSchema>;

export const SkillDistillationScopeSchema = z.enum(['project', 'global_candidate']);
export type SkillDistillationScope = z.infer<typeof SkillDistillationScopeSchema>;

export const SkillDistillationReviewDecisionSchema = z.enum(['approve', 'reject', 'ignore']);
export type SkillDistillationReviewDecision = z.infer<typeof SkillDistillationReviewDecisionSchema>;

export const ScanSkillDistillationSchema = z.object({
  dry_run: z.boolean().default(false),
  window_tasks: z.number().int().min(2).max(100).default(SKILL_DISTILLATION_DEFAULT_WINDOW_TASKS),
  window_days: z.number().int().min(1).max(90).default(SKILL_DISTILLATION_DEFAULT_WINDOW_DAYS),
});
export type ScanSkillDistillationInput = z.infer<typeof ScanSkillDistillationSchema>;

export const ReviewSkillDistillationCandidateSchema = z.object({
  decision: SkillDistillationReviewDecisionSchema,
  review_note: z.string().trim().max(2000).optional(),
  cooldown_days: z
    .number()
    .int()
    .min(1)
    .max(90)
    .default(SKILL_DISTILLATION_DEFAULT_COOLDOWN_DAYS),
  title: z.string().trim().min(1).max(200).optional(),
  priority: z.number().int().min(0).max(3).optional(),
  target_skill_hint: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9][a-z0-9-_]{0,79}$/, 'target_skill_hint must match ^[a-z0-9][a-z0-9-_]{0,79}$')
    .optional(),
  target_repos: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
  auto_dispatch: z.boolean().optional(),
});
export type ReviewSkillDistillationCandidateInput = z.infer<
  typeof ReviewSkillDistillationCandidateSchema
>;

// --- DTO Types ---

export interface SkillDistillationSnapshotDTO {
  candidate_id: string;
  pattern_key: string;
  signal_type: SkillDistillationSignalType;
  pattern_summary: string;
  source_task_keys: string[];
  repeated_paths: string[];
  repeated_commands: string[];
  recommended_scope: SkillDistillationScope;
  matched_project_ids: string[];
  target_skill_hint: string;
  status: SkillDistillationStatus;
  linked_task_key: string | null;
}

export interface SkillDistillationCandidateDTO {
  id: string;
  project_id: string;
  pattern_key: string;
  global_pattern_key: string;
  signal_type: SkillDistillationSignalType;
  pattern_summary: string;
  status: SkillDistillationStatus;
  recommended_scope: SkillDistillationScope;
  target_skill_hint: string;
  source_task_keys: string[];
  repeated_paths: string[];
  repeated_commands: string[];
  evidence_snippets: string[];
  proposal_ids: string[];
  matched_project_ids: string[];
  hit_count: number;
  last_detected_at: string;
  cooldown_until: string | null;
  cooldown_task_count: number;
  linked_task_key: string | null;
  linked_task_id: string | null;
  reviewed_by_role: string | null;
  reviewed_by_name: string | null;
  reviewed_by_user_id: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  redaction_reasons: RedactionReason[];
  created_at: string;
  updated_at: string;
}

export interface SkillDistillationCandidateCountsDTO {
  pending: number;
  approved: number;
  rejected: number;
  ignored: number;
}

export interface SkillDistillationCandidateListResponse {
  candidates: SkillDistillationCandidateDTO[];
  total: number;
  counts: SkillDistillationCandidateCountsDTO;
  limit: number;
  offset: number;
}

export interface SkillDistillationScanPatternPreviewDTO {
  pattern_key: string;
  global_pattern_key: string;
  signal_type: SkillDistillationSignalType;
  pattern_summary: string;
  source_task_keys: string[];
  repeated_paths: string[];
  repeated_commands: string[];
  recommended_scope: SkillDistillationScope;
  matched_project_ids: string[];
  target_skill_hint: string;
  action: 'create' | 'update' | 'suppressed_cooldown' | 'already_approved' | 'preview';
  existing_candidate_id: string | null;
  existing_status: SkillDistillationStatus | null;
  linked_task_key: string | null;
  cooldown_until: string | null;
}

export interface SkillDistillationScanResponse {
  project_id: string;
  dry_run: boolean;
  window_tasks: number;
  window_days: number;
  scanned_tasks_count: number;
  scanned_proposals_count: number;
  elapsed_ms: number;
  detected_count: number;
  created_count: number;
  updated_count: number;
  suppressed_count: number;
  patterns: SkillDistillationScanPatternPreviewDTO[];
  candidates: SkillDistillationCandidateDTO[];
}

// --- Pure 0-Token Pattern Normalization Helpers ---

const SCRIPT_EXTENSIONS = new Set([
  '.mjs',
  '.cjs',
  '.js',
  '.ts',
  '.ps1',
  '.py',
  '.sh',
  '.bash',
  '.zsh',
  '.bat',
  '.cmd',
]);

const AUTOMATION_SCRIPT_EXTENSIONS = new Set([
  '.mjs',
  '.cjs',
  '.ps1',
  '.py',
  '.sh',
  '.bash',
  '.zsh',
  '.bat',
  '.cmd',
]);

const SCRIPT_DIR_RE =
  /(?:^|\/)(?:scripts?|tools?|e2e|qa|verify|verification|automation|ci|workflows?|fixtures?|tmp|scratch|bin|helpers?|runners?)(?:\/|$)/i;

const UNIT_TEST_SUFFIX_RE = /\.(?:test|spec)\.(?:ts|tsx|js|jsx|mjs|cjs)$/i;
const WORKFLOW_JSON_RE = /(?:workflow|pipeline)[^/]*\.json$/i;
const IGNORED_PATH_RE = /(?:^|\/)(?:node_modules|dist|build|coverage|\.git|\.next|out)\//i;

const ROLE_TOKENS = new Set([
  'e2e',
  'test',
  'tests',
  'spec',
  'smoke',
  'verify',
  'verification',
  'check',
  'checks',
  'repro',
  'audit',
  'build',
  'deploy',
  'pack',
  'pkg',
  'run',
  'runner',
  'script',
  'vm',
  'probe',
  'bench',
  'sync',
  'migrate',
  'setup',
  'clean',
  'fix',
  'qa',
  'ui',
  'api',
  'cli',
  'workflow',
  'pipeline',
  'capture',
  'screenshot',
  'screenshots',
  'health',
  'install',
  'uninstall',
  'release',
  'sign',
]);

const VERB_PREFIX_TOKENS = new Set([
  'verify',
  'check',
  'test',
  'repro',
  'run',
  'vm',
  'e2e',
  'smoke',
  'capture',
  'probe',
  'bench',
  'deploy',
  'pack',
  'build',
  'qa',
]);

const TRIVIAL_COMMANDS = new Set([
  'npm test',
  'npm run test',
  'npm run build',
  'npm run typecheck',
  'npm run validate',
  'npm ci',
  'npm install',
  'pnpm test',
  'pnpm build',
  'yarn test',
  'yarn build',
  'tsc',
  'tsc --noemit',
  'pytest',
  'vitest',
  'vitest run',
  'cargo test',
  'cargo build',
  'go test ./...',
  'git status',
  'git diff',
]);

const TOOL_COMMAND_PREFIX_RE =
  /^(?:node|npx|pwsh|powershell|python3?|bash|sh|zsh|ssh|scp|adb|xcodebuild|xcrun|docker|playwright|curl|vboxmanage|vmrun|gh|orca|npm\s+run|pnpm|tsx|uv|uvx)\b/i;

export interface NormalizedScriptPattern {
  raw_path: string;
  normalized_path: string;
  pattern_key: string;
  global_pattern_key: string;
  target_skill_hint: string;
}

export function sanitizeSkillSlug(raw: string, fallback = 'project-workflow-helper'): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/<n>/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 64);
  if (cleaned.length >= 2 && /^[a-z0-9]/.test(cleaned)) {
    return cleaned;
  }
  return fallback;
}

function getFileExtension(filename: string): string {
  const dot = filename.lastIndexOf('.');
  if (dot <= 0) return '';
  return filename.slice(dot).toLowerCase();
}

const PRESERVED_ALPHANUM_TOKENS = new Set([
  'e2e',
  'i18n',
  'l10n',
  'a11y',
  'win32',
  'win64',
  'x64',
  'arm64',
  'utf8',
  'base64',
  'sha256',
  'md5',
  'fts5',
  'http2',
  's3',
  'k8s',
  'web3',
]);

function normalizeTicketDigitsInToken(token: string): string {
  const lower = token.toLowerCase();
  if (ROLE_TOKENS.has(lower) || PRESERVED_ALPHANUM_TOKENS.has(lower)) {
    return lower;
  }
  if (/^\d+$/.test(lower)) {
    return '<N>';
  }
  // Ticket-style prefixes: uninst239 -> uninst<N>, apm41 -> apm<N>, sv-12 -> sv<N>
  const ticketReplaced = lower.replace(/([a-z]{2,14})[-_]?(\d{2,})/g, '$1<N>');
  if (ticketReplaced !== lower) {
    return ticketReplaced;
  }
  // Single trailing digit on longer identifier words (e.g. runner1 -> runner<N>)
  return lower.replace(/^([a-z]{3,})(\d+)$/, '$1<N>');
}

function deriveSkillHintFromNormalizedPath(normalizedPath: string): string {
  const parts = normalizedPath.split('/').filter(Boolean);
  const filename = parts[parts.length - 1] ?? 'workflow';
  const ext = getFileExtension(filename);
  const stem = ext ? filename.slice(0, -ext.length) : filename;
  const dirPart = parts.length > 1 ? parts[parts.length - 2] : '';

  const tokens = stem
    .split(/[_-]+/)
    .map((t) => t.replace(/<n>/gi, '').replace(/\*/g, '').trim())
    .filter((t) => t.length >= 2);

  const chosen = tokens.length > 0 ? tokens.slice(0, 3) : [dirPart || 'script', 'helper'];
  return sanitizeSkillSlug(`${chosen.join('-')}-skill`, 'project-script-skill');
}

/**
 * Determines whether a file path represents a candidate ad-hoc script/tool/workflow file
 * and normalizes it into a deterministic pattern key (0-Token, pure string processing).
 */
export function normalizeScriptPathPattern(rawInput: string): NormalizedScriptPattern | null {
  const cleaned = rawInput
    .trim()
    .replace(/^['"`(]+|['"`),.;:]+$/g, '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '');

  if (!cleaned || cleaned.length > 260 || cleaned.includes(' ')) return null;
  if (IGNORED_PATH_RE.test(cleaned)) return null;
  if (cleaned.endsWith('.d.ts')) return null;

  const lastSlash = cleaned.lastIndexOf('/');
  const dir = lastSlash >= 0 ? cleaned.slice(0, lastSlash) : '';
  const filename = lastSlash >= 0 ? cleaned.slice(lastSlash + 1) : cleaned;
  if (!filename) return null;

  const isWorkflowJson = WORKFLOW_JSON_RE.test(filename);
  const ext = getFileExtension(filename);

  if (!isWorkflowJson && !SCRIPT_EXTENSIONS.has(ext)) {
    return null;
  }

  // Exclude ordinary unit test files (*.test.ts, *.spec.ts, etc.) to avoid false positives on every feature PR
  if (UNIT_TEST_SUFFIX_RE.test(filename)) {
    return null;
  }

  const inScriptDir = SCRIPT_DIR_RE.test(cleaned);
  const stem = ext ? filename.slice(0, -ext.length) : filename;
  const hasTicketOrNumber = /(?:[a-zA-Z]{2,14}[-_]?\d{2,}|\b\d{2,}\b)/.test(stem);
  const isAutomationExt = AUTOMATION_SCRIPT_EXTENSIONS.has(ext) || isWorkflowJson;

  // For plain .js/.ts files outside script/tool directories, require ticket-numbered or verification naming
  if (!isAutomationExt && !inScriptDir && !hasTicketOrNumber) {
    return null;
  }

  // Normalize directory segments (collapse numbered directories like runs/239/ -> runs/<N>/)
  const normalizedDir = dir
    ? dir
        .split('/')
        .filter(Boolean)
        .map((seg) => normalizeTicketDigitsInToken(seg.toLowerCase()))
        .join('/')
    : '';

  // Tokenize stem preserving separator style (default '_' if mixed)
  const sep = stem.includes('_') ? '_' : stem.includes('-') ? '-' : '_';
  const rawTokens = stem.toLowerCase().split(/[_-]+/).filter(Boolean);
  if (rawTokens.length === 0) return null;

  const digitNormTokens = rawTokens.map((tok) => normalizeTicketDigitsInToken(tok));
  const hasNumberToken = digitNormTokens.some((tok) => tok.includes('<N>'));

  let finalTokens: string[];
  if (hasNumberToken && digitNormTokens.length >= 2) {
    // Keep numbered anchors, leading prefix/verb token, and trailing functional role suffix;
    // collapse arbitrary middle/trailing scenario descriptor words to '*'
    finalTokens = [];
    for (let i = 0; i < digitNormTokens.length; i++) {
      const tok = digitNormTokens[i];
      const isLast = i === digitNormTokens.length - 1;
      const isAnchor =
        tok.includes('<N>') ||
        (i === 0 && (VERB_PREFIX_TOKENS.has(tok) || ROLE_TOKENS.has(tok))) ||
        (isLast && ROLE_TOKENS.has(tok));
      if (isAnchor) {
        finalTokens.push(tok);
      } else if (finalTokens[finalTokens.length - 1] !== '*') {
        finalTokens.push('*');
      }
    }
    if (finalTokens.length === 0) {
      finalTokens = digitNormTokens;
    }
  } else if (
    !hasNumberToken &&
    inScriptDir &&
    digitNormTokens.length >= 3 &&
    VERB_PREFIX_TOKENS.has(digitNormTokens[0]) &&
    ROLE_TOKENS.has(digitNormTokens[digitNormTokens.length - 1])
  ) {
    // e.g. scripts/verify_foo_e2e.mjs & scripts/verify_bar_e2e.mjs -> scripts/verify_*_e2e.mjs
    finalTokens = [digitNormTokens[0], '*', digitNormTokens[digitNormTokens.length - 1]];
  } else {
    // Only consider non-numbered scripts if they are in an explicit script/tool dir or workflow json
    if (!hasNumberToken && !inScriptDir && !isWorkflowJson) {
      return null;
    }
    finalTokens = digitNormTokens;
  }

  const normalizedFilename = `${finalTokens.join(sep)}${ext}`;
  const normalizedPath = normalizedDir ? `${normalizedDir}/${normalizedFilename}` : normalizedFilename;

  // Global pattern key strips project-specific prefix token before <N> only if generic, otherwise uses exact normalized path
  const globalPath = normalizedPath;
  const patternKey = `script:${normalizedPath}`;
  const globalPatternKey = `script:${globalPath}`;

  return {
    raw_path: cleaned,
    normalized_path: normalizedPath,
    pattern_key: patternKey,
    global_pattern_key: globalPatternKey,
    target_skill_hint: deriveSkillHintFromNormalizedPath(normalizedPath),
  };
}

const PATH_EXTRACT_RE =
  /(?:^|[\s'"`(])((?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.(?:mjs|cjs|js|ts|ps1|py|sh|bash|zsh|bat|cmd|json))(?=$|[\s'"`),.;:])/g;

/**
 * Extracts candidate file paths mentioned in free text (e.g. implementation_diffs, rationale, commands).
 */
export function extractCandidatePathsFromText(text: string): string[] {
  if (!text) return [];
  const results: string[] = [];
  const seen = new Set<string>();
  PATH_EXTRACT_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PATH_EXTRACT_RE.exec(text)) !== null) {
    const candidate = match[1]?.trim();
    if (!candidate) continue;
    if (/^https?:\/\//i.test(candidate)) continue;
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    results.push(candidate);
  }
  return results;
}

export interface NormalizedCommandPattern {
  raw_command: string;
  normalized_command: string;
  pattern_key: string;
  global_pattern_key: string;
  target_skill_hint: string;
}

/**
 * Normalizes multi-step or tool-heavy shell commands into a deterministic pattern key.
 * Ignores trivial single commands like `npm test` or `npm run build`.
 */
export function normalizeCommandPattern(rawCommand: string): NormalizedCommandPattern | null {
  const trimmed = rawCommand.replace(/\s+/g, ' ').trim();
  if (!trimmed || trimmed.length < 18) return null;

  const lower = trimmed.toLowerCase();
  if (TRIVIAL_COMMANDS.has(lower)) return null;

  const hasChain = /(?:&&|\|\||\||;)/.test(trimmed);
  const argCount = trimmed.split(/\s+/).length;
  const isToolCmd = TOOL_COMMAND_PREFIX_RE.test(trimmed);

  // Qualify only non-trivial commands: multi-step chains OR tool commands with >= 3 tokens / >= 40 chars
  if (!hasChain && !(isToolCmd && (argCount >= 3 || trimmed.length >= 40))) {
    return null;
  }

  let norm = trimmed;
  // Normalize URLs
  norm = norm.replace(/https?:\/\/[^\s'"]+/gi, '<URL>');
  // Normalize script file paths inside the command first
  for (const p of extractCandidatePathsFromText(norm)) {
    const sp = normalizeScriptPathPattern(p);
    if (sp) {
      norm = norm.split(p).join(sp.normalized_path);
    }
  }
  // Normalize task keys like APM-41, UNINST-239, SV-12
  norm = norm.replace(/\b[A-Z]{2,8}-\d+\b/g, '<TASK>');
  // Normalize quoted values
  norm = norm.replace(/"[^"]{1,160}"/g, '"<STR>"').replace(/'[^']{1,160}'/g, "'<STR>'");
  // Normalize absolute Unix/Windows paths
  norm = norm.replace(/(?:\/[A-Za-z0-9._-]+){2,}/g, (m) => {
    // Preserve normalized script paths already containing <N> or *
    if (m.includes('<N>') || m.includes('*')) return m;
    return '<PATH>';
  });
  norm = norm.replace(/[A-Za-z]:\\[^\s'"]+/g, '<PATH>');
  // Normalize --flag=value and --port 3292 style flags
  norm = norm.replace(/(--[a-z0-9-]+)=([^\s]+)/gi, '$1=<VAL>');
  norm = norm.replace(/(--(?:port|pid|id|run-id|task|build|round|timeout|dir|data-dir|out|output|file|url|host))\s+([^\s&|;]+)/gi, '$1 <VAL>');
  // Normalize UUIDs and long hex hashes
  norm = norm.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<UUID>');
  norm = norm.replace(/\b[0-9a-f]{8,40}\b/gi, '<HEX>');
  // Normalize remaining numbers
  norm = norm.replace(/\b\d+\b/g, '<N>');
  norm = norm.replace(/\s+/g, ' ').trim();

  if (!norm || norm.length < 14) return null;
  const canonical = norm.slice(0, 140);

  // Derive a readable skill hint from leading command tokens
  const cmdTokens = canonical
    .toLowerCase()
    .replace(/[<>|&;="']/g, ' ')
    .split(/[\s/._-]+/)
    .filter((t) => t.length >= 2 && !['node', 'npx', 'bash', 'sh', 'run', 'val', 'str', 'path', 'url', 'hex', 'task'].includes(t));
  const hint = sanitizeSkillSlug(
    `${cmdTokens.slice(0, 3).join('-') || 'cli-pipeline'}-skill`,
    'project-cli-skill',
  );

  return {
    raw_command: trimmed.slice(0, 300),
    normalized_command: canonical,
    pattern_key: `cmd:${canonical}`,
    global_pattern_key: `cmd:${canonical}`,
    target_skill_hint: hint,
  };
}

/**
 * Normalizes a failure handoff or retry error text into a stable signature for pitfall detection.
 */
export function normalizeRetryErrorPattern(
  failureMode: string,
  errorText: string,
): { pattern_key: string; global_pattern_key: string; summary: string; target_skill_hint: string } | null {
  const mode = failureMode.trim().toLowerCase();
  if (!mode || mode === 'unknown' || mode === 'no-handoff') return null;

  let norm = errorText
    .replace(/\r\n?/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!norm || norm.length < 12) return null;

  norm = norm
    .replace(/https?:\/\/[^\s'"]+/gi, '<URL>')
    .replace(/\b[A-Z]{2,8}-\d+\b/g, '<TASK>')
    .replace(/(?:\/[A-Za-z0-9._-]+){2,}/g, '<PATH>')
    .replace(/[A-Za-z]:\\[^\s'"]+/g, '<PATH>')
    .replace(/\b[0-9a-f]{8,40}\b/gi, '<HEX>')
    .replace(/\b\d+\b/g, '<N>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);

  if (norm.length < 10) return null;

  const key = `retry:${mode}:${norm.toLowerCase()}`;
  return {
    pattern_key: key,
    global_pattern_key: key,
    summary: `重复踩坑重试模式 [${mode}]：${norm}`,
    target_skill_hint: sanitizeSkillSlug(`${mode}-recovery-skill`, 'toolchain-recovery-skill'),
  };
}
