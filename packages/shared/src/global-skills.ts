import { z } from 'zod';
import { deriveOneLiner } from './knowledge.js';

// --- Global Skills Constants (APM-44) ---

export const GLOBAL_SKILL_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const GLOBAL_SKILL_SUMMARY_MAX_CHARS = 140;
export const GLOBAL_SKILL_MAX_FILES = 100;
export const GLOBAL_SKILL_MAX_FILE_BYTES = 512 * 1024; // 512 KB per file
export const GLOBAL_SKILL_MAX_BUNDLE_BYTES = 2 * 1024 * 1024; // 2 MB total UTF-8 bundle
export const GLOBAL_SKILL_MAX_PATH_LENGTH = 240;
export const GLOBAL_SKILL_SYNC_STATE_FILENAME = '.agentpm-skill-sync.json';

export const GLOBAL_SKILL_IGNORED_SEGMENTS = new Set([
  '.git',
  'node_modules',
  '.ds_store',
  'thumbs.db',
  'desktop.ini',
  '.svn',
  '.hg',
  '__pycache__',
  GLOBAL_SKILL_SYNC_STATE_FILENAME,
]);

const ALLOWED_ENV_TEMPLATE_BASENAMES = new Set([
  '.env.example',
  '.env.sample',
  '.env.template',
]);

// --- Schemas ---

export const GlobalSkillSlugSchema = z
  .string()
  .trim()
  .regex(GLOBAL_SKILL_SLUG_RE, 'slug must match ^[a-z0-9][a-z0-9._-]{0,63}$');

export const GlobalSkillStatusSchema = z.enum(['active', 'archived']);
export type GlobalSkillStatus = z.infer<typeof GlobalSkillStatusSchema>;

export const GlobalSkillStatusFilterSchema = z.enum(['active', 'archived', 'all']);
export type GlobalSkillStatusFilter = z.infer<typeof GlobalSkillStatusFilterSchema>;

export const GlobalSkillFileInputSchema = z.object({
  path: z.string().min(1).max(GLOBAL_SKILL_MAX_PATH_LENGTH),
  content: z.string(),
});
export type GlobalSkillFileInput = z.infer<typeof GlobalSkillFileInputSchema>;

export const UpsertGlobalSkillSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  summary: z.string().trim().max(500).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(30).optional(),
  status: GlobalSkillStatusSchema.optional(),
  changelog: z.string().trim().max(1000).optional(),
  base_version: z.number().int().min(0).nullable().optional(),
  force: z.boolean().optional(),
  files: z.array(GlobalSkillFileInputSchema).min(1).max(GLOBAL_SKILL_MAX_FILES),
});
export type UpsertGlobalSkillInput = z.infer<typeof UpsertGlobalSkillSchema>;

export const CreateGlobalSkillSchema = UpsertGlobalSkillSchema.extend({
  slug: GlobalSkillSlugSchema,
});
export type CreateGlobalSkillInput = z.infer<typeof CreateGlobalSkillSchema>;

export const RollbackGlobalSkillSchema = z.object({
  target_version: z.number().int().min(1),
  changelog: z.string().trim().max(1000).optional(),
  base_version: z.number().int().min(0).nullable().optional(),
  force: z.boolean().optional(),
});
export type RollbackGlobalSkillInput = z.infer<typeof RollbackGlobalSkillSchema>;

export const PatchGlobalSkillStatusSchema = z.object({
  status: GlobalSkillStatusSchema,
  changelog: z.string().trim().max(1000).optional(),
});
export type PatchGlobalSkillStatusInput = z.infer<typeof PatchGlobalSkillStatusSchema>;

export const ListGlobalSkillsQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  tag: z.string().trim().max(40).optional(),
  status: GlobalSkillStatusFilterSchema.optional(),
  limit: z.number().int().min(1).max(500).optional(),
  offset: z.number().int().min(0).optional(),
});
export type ListGlobalSkillsQuery = z.infer<typeof ListGlobalSkillsQuerySchema>;

export const GetGlobalSkillQuerySchema = z.object({
  version: z.number().int().min(1).optional(),
  file_paths: z.array(z.string().min(1).max(GLOBAL_SKILL_MAX_PATH_LENGTH)).max(100).optional(),
  include_files: z.boolean().optional(),
});
export type GetGlobalSkillQuery = z.infer<typeof GetGlobalSkillQuerySchema>;

// --- DTO Types ---

export interface GlobalSkillFileMetaDTO {
  path: string;
  sha256: string;
  size_bytes: number;
}

export interface GlobalSkillFileDTO extends GlobalSkillFileMetaDTO {
  content: string;
}

export interface GlobalSkillSummaryDTO {
  id: string;
  slug: string;
  name: string;
  summary: string;
  tags: string[];
  status: GlobalSkillStatus;
  version: number;
  bundle_sha256: string;
  file_count: number;
  total_bytes: number;
  changelog: string;
  updated_by: string;
  updated_by_role: string;
  created_at: string;
  updated_at: string;
}

export interface GlobalSkillDetailDTO extends GlobalSkillSummaryDTO {
  skill_md: string;
  files_manifest: GlobalSkillFileMetaDTO[];
  files?: GlobalSkillFileDTO[];
  missing_file_paths?: string[];
}

export interface GlobalSkillVersionSummaryDTO {
  id: string;
  skill_id: string;
  slug: string;
  version: number;
  name: string;
  summary: string;
  tags: string[];
  status: GlobalSkillStatus;
  bundle_sha256: string;
  file_count: number;
  total_bytes: number;
  changelog: string;
  change_type: string;
  updated_by: string;
  updated_by_role: string;
  created_at: string;
}

export interface GlobalSkillVersionDetailDTO extends GlobalSkillVersionSummaryDTO {
  skill_md: string;
  files_manifest: GlobalSkillFileMetaDTO[];
  files?: GlobalSkillFileDTO[];
}

export interface GlobalSkillDiffLine {
  type: 'context' | 'add' | 'remove';
  text: string;
  old_line: number | null;
  new_line: number | null;
}

export interface GlobalSkillDiffHunk {
  old_start: number;
  old_count: number;
  new_start: number;
  new_count: number;
  header: string;
  lines: GlobalSkillDiffLine[];
}

export interface GlobalSkillFileDiffDTO {
  path: string;
  status: 'added' | 'modified' | 'removed' | 'unchanged';
  old_sha256: string | null;
  new_sha256: string | null;
  added_lines: number;
  removed_lines: number;
  hunks: GlobalSkillDiffHunk[];
  unified_diff: string;
}

export interface GlobalSkillMetadataChangeDTO {
  field: string;
  before: unknown;
  after: unknown;
}

export interface GlobalSkillDiffDTO {
  slug: string;
  from_version: number;
  to_version: number;
  from_bundle_sha256: string;
  to_bundle_sha256: string;
  has_changes: boolean;
  metadata_changes: GlobalSkillMetadataChangeDTO[];
  summary: {
    files_added: number;
    files_modified: number;
    files_removed: number;
    files_unchanged: number;
    lines_added: number;
    lines_removed: number;
  };
  files: GlobalSkillFileDiffDTO[];
  unified_diff: string;
}

// --- Path, Secret & Canonical Bundle Helpers ---

export interface PathValidationResult {
  ok: boolean;
  normalized?: string;
  code?: 'INVALID_SKILL_FILE_PATH' | 'DISALLOWED_SKILL_FILE' | 'ENV_FILE_BLOCKED';
  reason?: string;
}

export function isBlockedEnvFilename(basename: string): boolean {
  const lower = basename.toLowerCase();
  if (ALLOWED_ENV_TEMPLATE_BASENAMES.has(lower)) return false;
  return lower === '.env' || lower.startsWith('.env.');
}

export function validateGlobalSkillFilePath(rawPath: string): PathValidationResult {
  if (typeof rawPath !== 'string' || rawPath.length === 0) {
    return { ok: false, code: 'INVALID_SKILL_FILE_PATH', reason: 'File path cannot be empty' };
  }
  if (rawPath.length > GLOBAL_SKILL_MAX_PATH_LENGTH) {
    return {
      ok: false,
      code: 'INVALID_SKILL_FILE_PATH',
      reason: `File path exceeds ${GLOBAL_SKILL_MAX_PATH_LENGTH} characters`,
    };
  }
  if (/[\0\r\n]/.test(rawPath)) {
    return {
      ok: false,
      code: 'INVALID_SKILL_FILE_PATH',
      reason: 'File path contains NUL or newline characters',
    };
  }
  if (rawPath.includes('\\')) {
    return {
      ok: false,
      code: 'INVALID_SKILL_FILE_PATH',
      reason: 'File path must use forward slashes ("/") without backslashes',
    };
  }
  if (rawPath.startsWith('/') || /^[A-Za-z]:/.test(rawPath)) {
    return {
      ok: false,
      code: 'INVALID_SKILL_FILE_PATH',
      reason: 'Absolute paths are forbidden',
    };
  }
  if (rawPath.endsWith('/')) {
    return {
      ok: false,
      code: 'INVALID_SKILL_FILE_PATH',
      reason: 'File path must not end with "/"',
    };
  }

  const segments = rawPath.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      return {
        ok: false,
        code: 'INVALID_SKILL_FILE_PATH',
        reason: `Unsafe path segment in "${rawPath}"`,
      };
    }
    const lower = seg.toLowerCase();
    if (GLOBAL_SKILL_IGNORED_SEGMENTS.has(lower)) {
      return {
        ok: false,
        code: 'DISALLOWED_SKILL_FILE',
        reason: `Filtered/disallowed path segment "${seg}" in "${rawPath}"`,
      };
    }
  }

  const basename = segments[segments.length - 1];
  if (isBlockedEnvFilename(basename)) {
    return {
      ok: false,
      code: 'ENV_FILE_BLOCKED',
      reason: `Refused potential secret environment file "${rawPath}"`,
    };
  }

  return { ok: true, normalized: segments.join('/') };
}

export function normalizeGlobalSkillTags(tags: readonly string[] | undefined): string[] {
  if (!tags || tags.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const clean = raw.trim().toLowerCase();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function compareCanonicalPath(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Produces the canonical manifest text hashed with SHA-256 to compute `bundle_sha256`.
 * Shared identically between server and zero-dependency CLI to ensure deterministic matching.
 */
export function buildGlobalSkillBundleCanonicalManifest(
  files: readonly { path: string; sha256: string }[],
): string {
  const sorted = [...files].sort((a, b) => compareCanonicalPath(a.path, b.path));
  const lines = ['global-skill-bundle/v1'];
  for (const f of sorted) {
    lines.push(`${f.path}\t${f.sha256}`);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Extracts optional name and description from YAML frontmatter of SKILL.md.
 */
export function extractSkillFrontmatterMeta(skillMd: string): {
  name?: string;
  description?: string;
} {
  const normalized = skillMd.replace(/\r\n?/g, '\n');
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized);
  if (!match) return {};
  const lines = match[1].split('\n');
  let name: string | undefined;
  let description: string | undefined;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const nameMatch = /^name\s*:\s*(.*)$/.exec(line);
    if (nameMatch) {
      const val = nameMatch[1].trim().replace(/^['"]|['"]$/g, '').trim();
      if (val) name = val;
      continue;
    }
    const descMatch = /^description\s*:\s*(.*)$/.exec(line);
    if (descMatch) {
      const rest = descMatch[1].trim();
      if (rest === '>' || rest === '>-' || rest === '|' || rest === '|-') {
        const block: string[] = [];
        while (i + 1 < lines.length && /^[ \t]+\S/.test(lines[i + 1])) {
          i++;
          block.push(lines[i].trim());
        }
        const joined = block.join(' ').trim();
        if (joined) description = joined;
      } else {
        const val = rest.replace(/^['"]|['"]$/g, '').trim();
        if (val) description = val;
      }
    }
  }
  return { name, description };
}

export function deriveGlobalSkillSummary(
  explicitSummary: string | undefined,
  skillMd: string,
  fallbackName: string,
): string {
  if (explicitSummary && explicitSummary.trim()) {
    return deriveOneLiner(explicitSummary, fallbackName, GLOBAL_SKILL_SUMMARY_MAX_CHARS);
  }
  const fm = extractSkillFrontmatterMeta(skillMd);
  if (fm.description) {
    return deriveOneLiner(fm.description, fallbackName, GLOBAL_SKILL_SUMMARY_MAX_CHARS);
  }
  // Fall back to first non-frontmatter non-heading prose line or heading
  const stripped = skillMd
    .replace(/\r\n?/g, '\n')
    .replace(/^---\n[\s\S]*?\n---(?:\n|$)/, '')
    .trim();
  const lines = stripped.split('\n').map((l) => l.trim()).filter(Boolean);
  const firstProse = lines.find((l) => !l.startsWith('#') && !l.startsWith('```')) ?? lines[0] ?? '';
  const cleaned = firstProse.replace(/^#+\s*/, '');
  return deriveOneLiner(cleaned, fallbackName, GLOBAL_SKILL_SUMMARY_MAX_CHARS);
}

/**
 * Additional secret detector specific to Global Skills bundles:
 * catches hardcoded high-entropy Bearer tokens (e.g. JWTs or live tokens >= 24 chars)
 * while allowing documentation placeholders like `Bearer <TOKEN>`, `Bearer ${token}`,
 * or `Bearer YOUR_TOKEN_HERE`.
 */
const HARDCODED_BEARER_PATTERN = /\bBearer\s+([A-Za-z0-9._~+/-]{24,}=*)/g;
const PLACEHOLDER_BEARER_HINTS = /^(?:your[_-]|example[_-]|sample[_-]|dummy[_-]|fake[_-]|test[_-]?placeholder|redacted|xxx+|000+|111+|aaa+)/i;

export function scanGlobalSkillExtraSecrets(files: readonly { path: string; content: string }[]): string[] {
  const hits = new Set<string>();
  for (const file of files) {
    const segs = file.path.split('/');
    const base = segs[segs.length - 1] ?? '';
    if (isBlockedEnvFilename(base)) {
      hits.add('env_file_blocked');
    }
    HARDCODED_BEARER_PATTERN.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = HARDCODED_BEARER_PATTERN.exec(file.content)) !== null) {
      const candidate = m[1];
      if (!candidate) continue;
      if (PLACEHOLDER_BEARER_HINTS.test(candidate)) continue;
      // Must contain at least two character classes (e.g. letters + digits/dots) to avoid English words
      const hasLetter = /[A-Za-z]/.test(candidate);
      const hasDigitOrSep = /[0-9._~+/-]/.test(candidate);
      if (hasLetter && hasDigitOrSep) {
        hits.add('bearer_token_literal');
        break;
      }
    }
  }
  return Array.from(hits);
}

// --- Zero-Dependency Pure TS Line-Level Unified Diff ---

const MAX_LCS_CELLS = 400_000;

function splitNormalizedLines(text: string): string[] {
  if (!text) return [];
  const normalized = text.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

function diffMiddleExactLcs(
  a: readonly string[],
  b: readonly string[],
  oldBase: number,
  newBase: number,
): GlobalSkillDiffLine[] {
  const n = a.length;
  const m = b.length;
  const stride = m + 1;
  const dp = new Int32Array((n + 1) * stride);

  for (let i = n - 1; i >= 0; i--) {
    const rowOff = i * stride;
    const nextRowOff = (i + 1) * stride;
    const lineA = a[i];
    for (let j = m - 1; j >= 0; j--) {
      if (lineA === b[j]) {
        dp[rowOff + j] = dp[nextRowOff + j + 1] + 1;
      } else {
        const down = dp[nextRowOff + j];
        const right = dp[rowOff + j + 1];
        dp[rowOff + j] = down >= right ? down : right;
      }
    }
  }

  const out: GlobalSkillDiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ type: 'context', text: a[i], old_line: oldBase + i, new_line: newBase + j });
      i++;
      j++;
    } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
      out.push({ type: 'remove', text: a[i], old_line: oldBase + i, new_line: null });
      i++;
    } else {
      out.push({ type: 'add', text: b[j], old_line: null, new_line: newBase + j });
      j++;
    }
  }
  while (i < n) {
    out.push({ type: 'remove', text: a[i], old_line: oldBase + i, new_line: null });
    i++;
  }
  while (j < m) {
    out.push({ type: 'add', text: b[j], old_line: null, new_line: newBase + j });
    j++;
  }
  return out;
}

function diffMiddleFallback(
  a: readonly string[],
  b: readonly string[],
  oldBase: number,
  newBase: number,
): GlobalSkillDiffLine[] {
  const bPositions = new Map<string, number[]>();
  for (let j = 0; j < b.length; j++) {
    const arr = bPositions.get(b[j]);
    if (arr) arr.push(j);
    else bPositions.set(b[j], [j]);
  }

  const out: GlobalSkillDiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ type: 'context', text: a[i], old_line: oldBase + i, new_line: newBase + j });
      i++;
      j++;
      continue;
    }
    const candidates = bPositions.get(a[i]);
    let matchedJ = -1;
    if (candidates) {
      for (const pos of candidates) {
        if (pos >= j && pos - j <= 32) {
          matchedJ = pos;
          break;
        }
      }
    }
    if (matchedJ !== -1) {
      while (j < matchedJ) {
        out.push({ type: 'add', text: b[j], old_line: null, new_line: newBase + j });
        j++;
      }
    } else {
      out.push({ type: 'remove', text: a[i], old_line: oldBase + i, new_line: null });
      i++;
    }
  }
  while (i < a.length) {
    out.push({ type: 'remove', text: a[i], old_line: oldBase + i, new_line: null });
    i++;
  }
  while (j < b.length) {
    out.push({ type: 'add', text: b[j], old_line: null, new_line: newBase + j });
    j++;
  }
  return out;
}

function buildHunks(lines: readonly GlobalSkillDiffLine[], contextLines: number): GlobalSkillDiffHunk[] {
  const changeIndices: number[] = [];
  for (let idx = 0; idx < lines.length; idx++) {
    if (lines[idx].type !== 'context') changeIndices.push(idx);
  }
  if (changeIndices.length === 0) return [];

  const ranges: Array<{ start: number; end: number }> = [];
  for (const idx of changeIndices) {
    const start = Math.max(0, idx - contextLines);
    const end = Math.min(lines.length - 1, idx + contextLines);
    const last = ranges[ranges.length - 1];
    if (last && start <= last.end + 1) {
      last.end = Math.max(last.end, end);
    } else {
      ranges.push({ start, end });
    }
  }

  return ranges.map(({ start, end }) => {
    const slice = lines.slice(start, end + 1);
    let oldStart = 0;
    let newStart = 0;
    let oldCount = 0;
    let newCount = 0;
    for (const ln of slice) {
      if (ln.old_line !== null) {
        if (oldStart === 0) oldStart = ln.old_line;
        oldCount++;
      }
      if (ln.new_line !== null) {
        if (newStart === 0) newStart = ln.new_line;
        newCount++;
      }
    }
    return {
      old_start: oldStart,
      old_count: oldCount,
      new_start: newStart,
      new_count: newCount,
      header: `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`,
      lines: slice,
    };
  });
}

export function computeTextUnifiedDiff(
  filePath: string,
  beforeText: string | null,
  afterText: string | null,
  options: { contextLines?: number } = {},
): {
  hunks: GlobalSkillDiffHunk[];
  addedLines: number;
  removedLines: number;
  unifiedDiff: string;
} {
  const contextLines = Math.max(0, options.contextLines ?? 3);
  const a = beforeText === null ? [] : splitNormalizedLines(beforeText);
  const b = afterText === null ? [] : splitNormalizedLines(afterText);

  let prefixLen = 0;
  const minLen = Math.min(a.length, b.length);
  while (prefixLen < minLen && a[prefixLen] === b[prefixLen]) {
    prefixLen++;
  }

  let suffixLen = 0;
  while (
    suffixLen < minLen - prefixLen &&
    a[a.length - 1 - suffixLen] === b[b.length - 1 - suffixLen]
  ) {
    suffixLen++;
  }

  const lines: GlobalSkillDiffLine[] = [];
  for (let i = 0; i < prefixLen; i++) {
    lines.push({ type: 'context', text: a[i], old_line: i + 1, new_line: i + 1 });
  }

  const midA = a.slice(prefixLen, a.length - suffixLen);
  const midB = b.slice(prefixLen, b.length - suffixLen);
  if (midA.length > 0 || midB.length > 0) {
    const midLines =
      midA.length * midB.length <= MAX_LCS_CELLS
        ? diffMiddleExactLcs(midA, midB, prefixLen + 1, prefixLen + 1)
        : diffMiddleFallback(midA, midB, prefixLen + 1, prefixLen + 1);
    for (const ln of midLines) lines.push(ln);
  }

  for (let k = 0; k < suffixLen; k++) {
    const oldIdx = a.length - suffixLen + k;
    const newIdx = b.length - suffixLen + k;
    lines.push({
      type: 'context',
      text: a[oldIdx],
      old_line: oldIdx + 1,
      new_line: newIdx + 1,
    });
  }

  let addedLines = 0;
  let removedLines = 0;
  for (const ln of lines) {
    if (ln.type === 'add') addedLines++;
    else if (ln.type === 'remove') removedLines++;
  }

  const hunks = buildHunks(lines, contextLines);
  if (hunks.length === 0) {
    return { hunks: [], addedLines: 0, removedLines: 0, unifiedDiff: '' };
  }

  const oldHeader = beforeText === null ? '/dev/null' : `a/${filePath}`;
  const newHeader = afterText === null ? '/dev/null' : `b/${filePath}`;
  const out: string[] = [`--- ${oldHeader}`, `+++ ${newHeader}`];
  for (const hunk of hunks) {
    out.push(hunk.header);
    for (const ln of hunk.lines) {
      const prefix = ln.type === 'add' ? '+' : ln.type === 'remove' ? '-' : ' ';
      out.push(`${prefix}${ln.text}`);
    }
  }
  return {
    hunks,
    addedLines,
    removedLines,
    unifiedDiff: out.join('\n'),
  };
}

export interface GlobalSkillVersionComparable {
  slug: string;
  version: number;
  name: string;
  summary: string;
  tags: string[];
  status: GlobalSkillStatus;
  bundle_sha256: string;
  files: GlobalSkillFileDTO[];
}

export function computeGlobalSkillVersionDiff(
  fromVer: GlobalSkillVersionComparable,
  toVer: GlobalSkillVersionComparable,
  options: { contextLines?: number } = {},
): GlobalSkillDiffDTO {
  const fromMap = new Map(fromVer.files.map((f) => [f.path, f]));
  const toMap = new Map(toVer.files.map((f) => [f.path, f]));
  const allPaths = Array.from(new Set([...fromMap.keys(), ...toMap.keys()])).sort(
    compareCanonicalPath,
  );

  const fileDiffs: GlobalSkillFileDiffDTO[] = [];
  const unifiedChunks: string[] = [];

  let filesAdded = 0;
  let filesModified = 0;
  let filesRemoved = 0;
  let filesUnchanged = 0;
  let linesAdded = 0;
  let linesRemoved = 0;

  for (const filePath of allPaths) {
    const oldFile = fromMap.get(filePath) ?? null;
    const newFile = toMap.get(filePath) ?? null;

    if (!oldFile && newFile) {
      filesAdded++;
      const res = computeTextUnifiedDiff(filePath, null, newFile.content, options);
      linesAdded += res.addedLines;
      linesRemoved += res.removedLines;
      if (res.unifiedDiff) unifiedChunks.push(res.unifiedDiff);
      fileDiffs.push({
        path: filePath,
        status: 'added',
        old_sha256: null,
        new_sha256: newFile.sha256,
        added_lines: res.addedLines,
        removed_lines: res.removedLines,
        hunks: res.hunks,
        unified_diff: res.unifiedDiff,
      });
    } else if (oldFile && !newFile) {
      filesRemoved++;
      const res = computeTextUnifiedDiff(filePath, oldFile.content, null, options);
      linesAdded += res.addedLines;
      linesRemoved += res.removedLines;
      if (res.unifiedDiff) unifiedChunks.push(res.unifiedDiff);
      fileDiffs.push({
        path: filePath,
        status: 'removed',
        old_sha256: oldFile.sha256,
        new_sha256: null,
        added_lines: res.addedLines,
        removed_lines: res.removedLines,
        hunks: res.hunks,
        unified_diff: res.unifiedDiff,
      });
    } else if (oldFile && newFile) {
      if (oldFile.sha256 === newFile.sha256 && oldFile.content === newFile.content) {
        filesUnchanged++;
        fileDiffs.push({
          path: filePath,
          status: 'unchanged',
          old_sha256: oldFile.sha256,
          new_sha256: newFile.sha256,
          added_lines: 0,
          removed_lines: 0,
          hunks: [],
          unified_diff: '',
        });
      } else {
        filesModified++;
        const res = computeTextUnifiedDiff(filePath, oldFile.content, newFile.content, options);
        linesAdded += res.addedLines;
        linesRemoved += res.removedLines;
        if (res.unifiedDiff) unifiedChunks.push(res.unifiedDiff);
        fileDiffs.push({
          path: filePath,
          status: 'modified',
          old_sha256: oldFile.sha256,
          new_sha256: newFile.sha256,
          added_lines: res.addedLines,
          removed_lines: res.removedLines,
          hunks: res.hunks,
          unified_diff: res.unifiedDiff,
        });
      }
    }
  }

  const metadataChanges: GlobalSkillMetadataChangeDTO[] = [];
  if (fromVer.name !== toVer.name) {
    metadataChanges.push({ field: 'name', before: fromVer.name, after: toVer.name });
  }
  if (fromVer.summary !== toVer.summary) {
    metadataChanges.push({ field: 'summary', before: fromVer.summary, after: toVer.summary });
  }
  const fromTags = normalizeGlobalSkillTags(fromVer.tags);
  const toTags = normalizeGlobalSkillTags(toVer.tags);
  if (fromTags.join(',') !== toTags.join(',')) {
    metadataChanges.push({ field: 'tags', before: fromTags, after: toTags });
  }
  if (fromVer.status !== toVer.status) {
    metadataChanges.push({ field: 'status', before: fromVer.status, after: toVer.status });
  }

  const hasChanges =
    filesAdded > 0 || filesModified > 0 || filesRemoved > 0 || metadataChanges.length > 0;

  return {
    slug: toVer.slug,
    from_version: fromVer.version,
    to_version: toVer.version,
    from_bundle_sha256: fromVer.bundle_sha256,
    to_bundle_sha256: toVer.bundle_sha256,
    has_changes: hasChanges,
    metadata_changes: metadataChanges,
    summary: {
      files_added: filesAdded,
      files_modified: filesModified,
      files_removed: filesRemoved,
      files_unchanged: filesUnchanged,
      lines_added: linesAdded,
      lines_removed: linesRemoved,
    },
    files: fileDiffs,
    unified_diff: unifiedChunks.join('\n'),
  };
}
