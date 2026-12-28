import {
  GLOBAL_SKILL_IGNORED_SEGMENTS,
  GLOBAL_SKILL_MAX_BUNDLE_BYTES,
  GLOBAL_SKILL_MAX_FILES,
  GLOBAL_SKILL_MAX_FILE_BYTES,
  GLOBAL_SKILL_SLUG_RE,
  extractSkillFrontmatterMeta,
  validateGlobalSkillFilePath,
  type GlobalSkillFileInput,
} from '@agent-pm/shared';
import { ApiError } from './api';

export interface ImportedFileRaw {
  relativePath: string;
  bytes: Uint8Array;
}

export interface SkippedImportFile {
  path: string;
  reason: string;
}

export interface ExtractedSkillBundle {
  suggestedSlug: string | null;
  suggestedName: string | null;
  suggestedSummary: string | null;
  files: GlobalSkillFileInput[];
  skipped: SkippedImportFile[];
  totalBytes: number;
}

const EXTRA_IGNORED_SEGMENTS = new Set(['__macosx']);

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function sanitizeSlugCandidate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/\.zip$/i, '')
    .replace(/-v\d+$/i, '')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/-+/g, '-')
    .slice(0, 64);
  if (!cleaned || !GLOBAL_SKILL_SLUG_RE.test(cleaned)) {
    return null;
  }
  return cleaned;
}

function normalizeRawRelativePath(raw: string): string {
  return raw
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/^(?:\.\/)+/, '');
}

function hasIgnoredSegment(relPath: string): string | null {
  const segments = relPath.split('/').filter(Boolean);
  for (const seg of segments) {
    const lower = seg.toLowerCase();
    if (GLOBAL_SKILL_IGNORED_SEGMENTS.has(lower) || EXTRA_IGNORED_SEGMENTS.has(lower)) {
      return seg;
    }
  }
  return null;
}

function decodeStrictUtf8(bytes: Uint8Array): string | null {
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0) return null;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * Normalizes a set of raw imported files (from folder picker, drag-and-drop, or zip)
 * into a clean Global Skill bundle:
 * - Filters `.git`, `node_modules`, `.DS_Store`, `__MACOSX`, `.env*`, and binary files
 * - Auto-strips a single common wrapper directory (e.g. `my-skill/SKILL.md` -> `SKILL.md`)
 * - Infers slug, name, and summary from directory name / SKILL.md frontmatter
 */
export function normalizeImportedBundle(
  rawEntries: readonly ImportedFileRaw[],
  hintName?: string | null,
): ExtractedSkillBundle {
  const skipped: SkippedImportFile[] = [];
  const candidates: Array<{ cleanPath: string; bytes: Uint8Array }> = [];

  for (const entry of rawEntries) {
    const cleanPath = normalizeRawRelativePath(entry.relativePath);
    if (!cleanPath || cleanPath.endsWith('/')) continue;

    const ignoredSeg = hasIgnoredSegment(cleanPath);
    if (ignoredSeg) {
      skipped.push({ path: cleanPath, reason: `自动忽略目录/系统文件 (${ignoredSeg})` });
      continue;
    }

    candidates.push({ cleanPath, bytes: entry.bytes });
  }

  // Detect single common wrapper directory (e.g. `my-skill/SKILL.md`, `my-skill/scripts/a.mjs`)
  let strippedRoot: string | null = null;
  if (candidates.length > 0) {
    const hasRootSkillMd = candidates.some((c) => c.cleanPath === 'SKILL.md');
    if (!hasRootSkillMd) {
      const firstSegments = new Set<string>();
      let allNested = true;
      for (const c of candidates) {
        const slashIdx = c.cleanPath.indexOf('/');
        if (slashIdx <= 0) {
          allNested = false;
          break;
        }
        firstSegments.add(c.cleanPath.slice(0, slashIdx));
      }
      if (allNested && firstSegments.size === 1) {
        strippedRoot = Array.from(firstSegments)[0] ?? null;
      }
    }
  }

  const files: GlobalSkillFileInput[] = [];
  const seen = new Set<string>();
  let totalBytes = 0;

  for (const item of candidates) {
    const relPath = strippedRoot
      ? item.cleanPath.slice(strippedRoot.length + 1)
      : item.cleanPath;

    if (!relPath) continue;

    const pathCheck = validateGlobalSkillFilePath(relPath);
    if (!pathCheck.ok || !pathCheck.normalized) {
      skipped.push({
        path: relPath,
        reason:
          pathCheck.code === 'ENV_FILE_BLOCKED'
            ? '已拦截敏感环境文件 (.env)'
            : pathCheck.reason ?? '非法路径',
      });
      continue;
    }

    const normalizedPath = pathCheck.normalized;
    if (seen.has(normalizedPath)) {
      skipped.push({ path: normalizedPath, reason: '重复路径已去重' });
      continue;
    }

    if (item.bytes.byteLength > GLOBAL_SKILL_MAX_FILE_BYTES) {
      skipped.push({
        path: normalizedPath,
        reason: `超过单文件上限 (${formatByteSize(GLOBAL_SKILL_MAX_FILE_BYTES)})`,
      });
      continue;
    }

    const text = decodeStrictUtf8(item.bytes);
    if (text === null) {
      skipped.push({ path: normalizedPath, reason: '二进制或非 UTF-8 文本文件已过滤' });
      continue;
    }

    if (files.length >= GLOBAL_SKILL_MAX_FILES) {
      skipped.push({
        path: normalizedPath,
        reason: `超过最大文件数量上限 (${GLOBAL_SKILL_MAX_FILES})`,
      });
      continue;
    }

    if (totalBytes + item.bytes.byteLength > GLOBAL_SKILL_MAX_BUNDLE_BYTES) {
      skipped.push({
        path: normalizedPath,
        reason: `超过总包体上限 (${formatByteSize(GLOBAL_SKILL_MAX_BUNDLE_BYTES)})`,
      });
      continue;
    }

    seen.add(normalizedPath);
    totalBytes += item.bytes.byteLength;
    files.push({ path: normalizedPath, content: text });
  }

  files.sort((a, b) => {
    if (a.path === 'SKILL.md') return -1;
    if (b.path === 'SKILL.md') return 1;
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  });

  const skillMdFile = files.find((f) => f.path === 'SKILL.md');
  const fm = skillMdFile ? extractSkillFrontmatterMeta(skillMdFile.content) : {};

  const suggestedSlug =
    sanitizeSlugCandidate(strippedRoot) ??
    sanitizeSlugCandidate(fm.name) ??
    sanitizeSlugCandidate(hintName);

  return {
    suggestedSlug,
    suggestedName: fm.name ?? null,
    suggestedSummary: fm.description ?? null,
    files,
    skipped,
    totalBytes,
  };
}

async function inflateDeflateRaw(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('当前环境不支持 DecompressionStream，请改用本地目录或拖拽 SKILL.md 上传');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  void writer.write(copy).then(() => writer.close());

  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > GLOBAL_SKILL_MAX_FILE_BYTES + 1024) {
        await reader.cancel();
        throw new Error('压缩包内单文件解压体积超过 512 KB 上限');
      }
      chunks.push(value);
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

/**
 * Zero-dependency PKZIP text extractor supporting Store (0) and Deflate (8).
 * Works natively in modern browsers and Node.js >= 20 without external zip libraries.
 */
export async function extractZipTextFiles(
  input: ArrayBuffer | Uint8Array,
  zipFilename?: string | null,
): Promise<ExtractedSkillBundle> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength < 22) {
    throw new Error('无效的 .zip 压缩包：文件过小');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate End of Central Directory (EOCD: 0x06054b50)
  const minPos = Math.max(0, bytes.byteLength - 65557);
  let eocdPos = -1;
  for (let pos = bytes.byteLength - 22; pos >= minPos; pos--) {
    if (view.getUint32(pos, true) === 0x06054b50) {
      const commentLen = view.getUint16(pos + 20, true);
      if (pos + 22 + commentLen === bytes.byteLength) {
        eocdPos = pos;
        break;
      }
    }
  }

  if (eocdPos === -1) {
    throw new Error('无法解析 .zip 压缩包：未找到 PKZIP 目录尾 (EOCD)');
  }

  const entryCount = view.getUint16(eocdPos + 10, true);
  const cdSize = view.getUint32(eocdPos + 12, true);
  const cdOffset = view.getUint32(eocdPos + 16, true);

  if (cdOffset + cdSize > bytes.byteLength) {
    throw new Error('无效的 .zip 压缩包：目录偏移越界');
  }

  const rawEntries: ImportedFileRaw[] = [];
  const preSkipped: SkippedImportFile[] = [];
  const nameDecoder = new TextDecoder('utf-8');

  let cursor = cdOffset;
  for (let idx = 0; idx < entryCount && cursor + 46 <= cdOffset + cdSize; idx++) {
    const sig = view.getUint32(cursor, true);
    if (sig !== 0x02014b50) {
      throw new Error('无效的 .zip 压缩包：中央目录签名损坏');
    }

    const method = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const rawName = nameDecoder.decode(
      bytes.subarray(cursor + 46, cursor + 46 + nameLen),
    );
    cursor += 46 + nameLen + extraLen + commentLen;

    if (!rawName || rawName.endsWith('/')) continue;

    // Early filter ignored segments before inflating
    const cleanForFilter = normalizeRawRelativePath(rawName);
    const ignored = hasIgnoredSegment(cleanForFilter);
    if (ignored) {
      preSkipped.push({ path: cleanForFilter, reason: `自动忽略目录/系统文件 (${ignored})` });
      continue;
    }

    if (uncompressedSize > GLOBAL_SKILL_MAX_FILE_BYTES) {
      preSkipped.push({
        path: cleanForFilter,
        reason: `超过单文件上限 (${formatByteSize(GLOBAL_SKILL_MAX_FILE_BYTES)})`,
      });
      continue;
    }

    if (localHeaderOffset + 30 > bytes.byteLength) {
      preSkipped.push({ path: cleanForFilter, reason: '本地文件头越界' });
      continue;
    }

    if (view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
      preSkipped.push({ path: cleanForFilter, reason: '本地文件头签名异常' });
      continue;
    }

    const lfhNameLen = view.getUint16(localHeaderOffset + 26, true);
    const lfhExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
    const dataEnd = dataStart + compressedSize;

    if (dataEnd > bytes.byteLength) {
      preSkipped.push({ path: cleanForFilter, reason: '压缩数据段越界' });
      continue;
    }

    const compressedSlice = bytes.subarray(dataStart, dataEnd);
    let fileBytes: Uint8Array;
    if (method === 0) {
      fileBytes = compressedSlice;
    } else if (method === 8) {
      try {
        fileBytes = await inflateDeflateRaw(compressedSlice);
      } catch (err) {
        preSkipped.push({
          path: cleanForFilter,
          reason: err instanceof Error ? err.message : 'Deflate 解压失败',
        });
        continue;
      }
    } else {
      preSkipped.push({
        path: cleanForFilter,
        reason: `不支持的 ZIP 压缩算法 (method=${method})`,
      });
      continue;
    }

    rawEntries.push({ relativePath: cleanForFilter, bytes: fileBytes });
  }

  const normalized = normalizeImportedBundle(rawEntries, zipFilename);
  return {
    ...normalized,
    skipped: [...preSkipped, ...normalized.skipped],
  };
}

// --- CLI Pull & Cold-Start Command Generators (AC-4) ---

export type GlobalSkillCommandScope = 'all' | 'slug' | 'tag';

export interface GlobalSkillCommandOptions {
  origin: string;
  scope: GlobalSkillCommandScope;
  slug?: string;
  tag?: string;
  targetDir?: string;
}

function shellQuoteIfNeeded(value: string): string {
  if (/^[a-zA-Z0-9._:/~-]+$/.test(value)) {
    return value;
  }
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function normalizeOrigin(rawOrigin: string): string {
  const trimmed = rawOrigin.trim().replace(/\/+$/, '');
  return trimmed || 'http://127.0.0.1:3200';
}

/**
 * Generates a 0-Token incremental pull command using `global-skills-sync.mjs`.
 */
export function buildGlobalSkillPullCommand(
  options: GlobalSkillCommandOptions,
): string {
  const origin = normalizeOrigin(options.origin);
  const targetDir = (options.targetDir?.trim() || '~/.gemini/skills');
  const parts = [
    'node',
    '~/.gemini/skills/agent-pm/scripts/global-skills-sync.mjs',
    'pull',
  ];

  if (options.scope === 'slug' && options.slug?.trim()) {
    parts.push(shellQuoteIfNeeded(options.slug.trim()));
  } else if (options.scope === 'tag' && options.tag?.trim()) {
    parts.push('--tag', shellQuoteIfNeeded(options.tag.trim()));
  } else {
    parts.push('--all');
  }

  parts.push('--url', shellQuoteIfNeeded(origin));
  parts.push('--target', shellQuoteIfNeeded(targetDir));
  return parts.join(' ');
}

/**
 * Generates a zero-dependency new-machine cold-start command using `/api/global-skills/bootstrap.mjs`.
 * Strictly uses a `<YOUR_AGENT_PM_TOKEN>` placeholder — never embeds real secrets.
 */
export function buildGlobalSkillBootstrapCommand(
  options: GlobalSkillCommandOptions,
): string {
  const origin = normalizeOrigin(options.origin);
  const targetDir = (options.targetDir?.trim() || '~/.gemini/skills');
  const args = [
    '--url',
    shellQuoteIfNeeded(origin),
    '--token',
    '<YOUR_AGENT_PM_TOKEN>',
    '--target',
    shellQuoteIfNeeded(targetDir),
  ];

  if (options.scope === 'slug' && options.slug?.trim()) {
    args.push(shellQuoteIfNeeded(options.slug.trim()));
  } else if (options.scope === 'tag' && options.tag?.trim()) {
    args.push('--tag', shellQuoteIfNeeded(options.tag.trim()));
  } else {
    args.push('--all');
  }

  return `curl -fsSL ${shellQuoteIfNeeded(`${origin}/api/global-skills/bootstrap.mjs`)} | node - ${args.join(' ')}`;
}

// --- Error Formatting for 409 Conflict & 422 Secret Block (AC-3) ---

export interface FormattedSkillApiError {
  kind: 'conflict' | 'secret' | 'generic';
  title: string;
  message: string;
  currentVersion?: number;
  rules?: string[];
}

export function formatGlobalSkillApiError(
  err: unknown,
  fallbackMessage: string,
): FormattedSkillApiError {
  if (!(err instanceof ApiError)) {
    return {
      kind: 'generic',
      title: '操作失败',
      message: err instanceof Error && err.message ? err.message : fallbackMessage,
    };
  }

  const detailsObj =
    err.details && typeof err.details === 'object'
      ? (err.details as Record<string, unknown>)
      : null;

  if (err.status === 409 || err.code === 'VERSION_CONFLICT') {
    const currentVersion =
      typeof detailsObj?.current_version === 'number'
        ? detailsObj.current_version
        : undefined;
    return {
      kind: 'conflict',
      title: '版本冲突 (409)',
      message: err.message || '远端 Skill 已有更新版本，请刷新后重试或确认覆盖。',
      currentVersion,
    };
  }

  if (err.status === 422 || err.code === 'SECRET_LEAK_DETECTED') {
    const rules = Array.isArray(detailsObj?.rules)
      ? detailsObj.rules.filter((r): r is string => typeof r === 'string')
      : undefined;
    return {
      kind: 'secret',
      title: '安全脱敏拦截 (422)',
      message:
        err.message || '检测到疑似密钥、Token 或敏感凭据，服务端已拒收本次写入。',
      rules,
    };
  }

  return {
    kind: 'generic',
    title: `请求失败 (${err.status})`,
    message: err.message || fallbackMessage,
  };
}
