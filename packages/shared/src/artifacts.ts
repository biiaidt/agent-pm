import type {
  ArtifactDTO,
  ArtifactKind,
  ResolvedEvidenceRef,
  SubmitRunReportInput,
} from './schemas.js';

/**
 * Image MIME types that are safe to render inline in `<img>` without script execution risk.
 * `image/svg+xml` is intentionally excluded to prevent inline SVG XSS.
 */
export const SAFE_INLINE_IMAGE_MIMES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

const TEXT_APPLICATION_MIMES: ReadonlySet<string> = new Set([
  'application/json',
  'application/ld+json',
  'application/x-ndjson',
  'application/jsonl',
  'application/xml',
  'application/yaml',
  'application/x-yaml',
  'application/javascript',
  'application/x-javascript',
  'application/typescript',
  'application/sql',
  'application/x-sh',
  'application/x-httpd-php',
]);

const TEXT_EXTENSIONS: ReadonlySet<string> = new Set([
  '.log',
  '.txt',
  '.md',
  '.markdown',
  '.json',
  '.jsonl',
  '.ndjson',
  '.csv',
  '.tsv',
  '.xml',
  '.junit',
  '.yaml',
  '.yml',
  '.har',
  '.crash',
  '.ips',
  '.trace',
  '.diff',
  '.patch',
  '.out',
  '.err',
  '.tap',
  '.html',
  '.htm',
  '.css',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.sh',
  '.bash',
  '.zsh',
  '.sql',
  '.toml',
  '.ini',
  '.conf',
]);

const BINARY_EXTENSIONS: ReadonlySet<string> = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.bmp',
  '.ico',
  '.mp4',
  '.webm',
  '.mov',
  '.mkv',
  '.avi',
  '.mp3',
  '.wav',
  '.ogg',
  '.flac',
  '.zip',
  '.gz',
  '.tgz',
  '.tar',
  '.7z',
  '.rar',
  '.pdf',
  '.wasm',
  '.exe',
  '.msi',
  '.apk',
  '.aab',
  '.ipa',
  '.dmg',
  '.pkg',
  '.deb',
  '.rpm',
  '.dll',
  '.so',
  '.dylib',
  '.bin',
  '.sqlite',
  '.db',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
]);

const TEXT_ARTIFACT_KINDS: ReadonlySet<ArtifactKind> = new Set([
  'build_log',
  'test_log',
  'diff_stat',
  'transcript_excerpt',
]);

const EXT_TO_MIME: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.svgz': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.har': 'application/json',
  '.jsonl': 'application/x-ndjson',
  '.ndjson': 'application/x-ndjson',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.csv': 'text/csv',
  '.tsv': 'text/tab-separated-values',
  '.xml': 'application/xml',
  '.junit': 'application/xml',
  '.yaml': 'text/yaml',
  '.yml': 'text/yaml',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.css': 'text/css',
  '.log': 'text/plain',
  '.txt': 'text/plain',
  '.out': 'text/plain',
  '.err': 'text/plain',
  '.diff': 'text/plain',
  '.patch': 'text/plain',
  '.tap': 'text/plain',
  '.trace': 'text/plain',
  '.crash': 'text/plain',
  '.ips': 'text/plain',
  '.ts': 'text/plain',
  '.tsx': 'text/plain',
  '.js': 'text/javascript',
  '.jsx': 'text/plain',
  '.mjs': 'text/javascript',
  '.cjs': 'text/javascript',
  '.py': 'text/plain',
  '.sh': 'text/plain',
  '.bash': 'text/plain',
  '.zsh': 'text/plain',
  '.sql': 'text/plain',
  '.toml': 'text/plain',
  '.ini': 'text/plain',
  '.conf': 'text/plain',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
  '.tgz': 'application/gzip',
  '.tar': 'application/x-tar',
  '.pdf': 'application/pdf',
  '.wasm': 'application/wasm',
  '.apk': 'application/vnd.android.package-archive',
  '.ipa': 'application/octet-stream',
  '.dmg': 'application/x-apple-diskimage',
  '.exe': 'application/vnd.microsoft.portable-executable',
  '.msi': 'application/x-msi',
  '.pkg': 'application/octet-stream',
  '.aab': 'application/octet-stream',
};

export function getFilenameExt(filename: string): string {
  const base = filename.split(/[\\/]/).pop() ?? '';
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === base.length - 1) return '';
  return base.slice(dotIdx).toLowerCase();
}

export function normalizeBaseMime(rawMime?: string | null): string {
  if (!rawMime) return '';
  const base = rawMime.split(';')[0]?.trim().toLowerCase() ?? '';
  if (base === 'image/jpg') return 'image/jpeg';
  return base;
}

/**
 * Resolves a canonical base MIME type for an artifact.
 * Never allows `.svg` / `.svgz` filenames to masquerade as another image MIME type.
 */
export function resolveArtifactMimeType(
  filename: string,
  rawMime?: string | null,
  options?: { preferText?: boolean },
): string {
  const ext = getFilenameExt(filename);
  if (ext === '.svg' || ext === '.svgz') {
    return 'image/svg+xml';
  }
  const base = normalizeBaseMime(rawMime);
  if (base && base !== 'application/octet-stream') {
    return base;
  }
  const inferred = EXT_TO_MIME[ext];
  if (inferred) return inferred;
  return options?.preferText ? 'text/plain' : 'application/octet-stream';
}

export function isSafeInlineImageArtifact(
  filename: string,
  mimeType?: string | null,
): boolean {
  const ext = getFilenameExt(filename);
  if (ext === '.svg' || ext === '.svgz') return false;
  const resolved = resolveArtifactMimeType(filename, mimeType);
  return SAFE_INLINE_IMAGE_MIMES.has(resolved);
}

export function isTextArtifact(
  filename: string,
  mimeType?: string | null,
  kind?: ArtifactKind,
): boolean {
  const ext = getFilenameExt(filename);
  if (ext === '.svg' || ext === '.svgz' || BINARY_EXTENSIONS.has(ext)) {
    return false;
  }
  const resolved = resolveArtifactMimeType(filename, mimeType);
  if (
    resolved.startsWith('image/') ||
    resolved.startsWith('video/') ||
    resolved.startsWith('audio/') ||
    resolved.startsWith('font/') ||
    resolved === 'application/zip' ||
    resolved === 'application/gzip' ||
    resolved === 'application/x-tar' ||
    resolved === 'application/pdf' ||
    resolved === 'application/wasm'
  ) {
    return false;
  }
  if (resolved.startsWith('text/')) {
    return true;
  }
  if (
    TEXT_APPLICATION_MIMES.has(resolved) ||
    resolved.endsWith('+json') ||
    (resolved.endsWith('+xml') && !resolved.startsWith('image/'))
  ) {
    return true;
  }
  if (resolved === 'application/octet-stream') {
    if (TEXT_EXTENSIONS.has(ext)) return true;
    if (kind && TEXT_ARTIFACT_KINDS.has(kind)) return true;
  }
  return false;
}

/**
 * Inspects leading bytes to detect SVG markup even if uploaded under a spoofed extension/MIME.
 */
export function looksLikeSvgBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength === 0) return false;
  const head = new TextDecoder('utf-8', { fatal: false })
    .decode(bytes.subarray(0, Math.min(bytes.byteLength, 2048)))
    .replace(/^\uFEFF/, '')
    .trimStart()
    .toLowerCase();
  if (head.startsWith('<svg') || head.startsWith('<!doctype svg')) {
    return true;
  }
  if ((head.startsWith('<?xml') || head.startsWith('<!--')) && head.includes('<svg')) {
    return true;
  }
  return false;
}

/**
 * Inspects leading bytes (up to 8KB) for well-known binary magic headers or NUL bytes (`0x00`),
 * preventing binary files from ever being streamed as garbage text lines.
 */
export function looksLikeBinaryBytes(bytes: Uint8Array): boolean {
  const len = Math.min(bytes.byteLength, 8192);
  if (len === 0) return false;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    len >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return true;
  }
  // JPEG: FF D8 FF
  if (len >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return true;
  }
  // GIF87a / GIF89a
  if (
    len >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    return true;
  }
  // WebP: RIFF....WEBP
  if (
    len >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return true;
  }
  // ZIP: PK\x03\x04 / PK\x05\x06 / PK\x07\x08
  if (
    len >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07)
  ) {
    return true;
  }
  // GZIP: 1F 8B
  if (len >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    return true;
  }
  // PDF: %PDF-
  if (
    len >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  ) {
    return true;
  }
  // MP4 / QuickTime ISO BMFF: ....ftyp
  if (
    len >= 8 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    return true;
  }

  for (let i = 0; i < len; i++) {
    if (bytes[i] === 0x00) {
      return true;
    }
  }
  return false;
}

function sanitizeRefFilenameCandidate(raw: string): string {
  const base = (raw.replace(/\\/g, '/').split('/').pop() ?? '').trim();
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '');
  return cleaned.slice(0, 120);
}

function extractCandidateArtifactId(trimmed: string): string {
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('artifact:')) {
    return trimmed.slice('artifact:'.length).trim();
  }
  const urlMatch = /\/api\/artifacts\/([^/?#]+)/i.exec(trimmed);
  if (urlMatch?.[1]) {
    try {
      return decodeURIComponent(urlMatch[1]).trim();
    } catch {
      return urlMatch[1].trim();
    }
  }
  return trimmed;
}

function buildMatchedEvidenceRef(
  rawRef: string,
  art: ArtifactDTO,
  matchBy: 'id' | 'filename' | 'basename',
): ResolvedEvidenceRef {
  return {
    raw_ref: rawRef,
    matched: true,
    match_by: matchBy,
    artifact_id: art.id,
    filename: art.filename,
    kind: art.kind,
    mime_type: art.mime_type,
    size_bytes: art.size_bytes,
    sha256: art.sha256,
    is_image: art.is_image,
    is_text: art.is_text,
    url: art.url,
    download_url: art.download_url,
    attachment_url: art.attachment_url,
    content_url: art.content_url,
  };
}

/**
 * Matches an `evidence_refs` entry against uploaded Run `artifacts` by:
 * 1) Artifact ID (`<uuid>`, `artifact:<uuid>`, or `/api/artifacts/<uuid>`),
 * 2) Exact or sanitized filename (`unit-test.log`),
 * 3) Basename of a local path (`/tmp/evidence/unit-test.log`).
 *
 * Unmatched historical local-path strings resolve cleanly with `matched: false`.
 */
export function resolveEvidenceRef(
  rawRef: string,
  artifacts: readonly ArtifactDTO[],
): ResolvedEvidenceRef {
  const trimmed = rawRef.trim();
  if (trimmed && artifacts.length > 0) {
    const candidateId = extractCandidateArtifactId(trimmed).toLowerCase();

    // 1. Match by artifact ID
    for (let i = artifacts.length - 1; i >= 0; i--) {
      if (artifacts[i].id.toLowerCase() === candidateId) {
        return buildMatchedEvidenceRef(rawRef, artifacts[i], 'id');
      }
    }

    const isBareFilename = !trimmed.includes('/') && !trimmed.includes('\\');
    if (isBareFilename) {
      // 2a. Exact filename match
      for (let i = artifacts.length - 1; i >= 0; i--) {
        if (artifacts[i].filename === trimmed) {
          return buildMatchedEvidenceRef(rawRef, artifacts[i], 'filename');
        }
      }
      // 2b. Case-insensitive or sanitized bare filename match
      const sanitizedBare = sanitizeRefFilenameCandidate(trimmed).toLowerCase();
      const lowerBare = trimmed.toLowerCase();
      for (let i = artifacts.length - 1; i >= 0; i--) {
        const fnLower = artifacts[i].filename.toLowerCase();
        if (fnLower === lowerBare || (sanitizedBare && fnLower === sanitizedBare)) {
          return buildMatchedEvidenceRef(rawRef, artifacts[i], 'filename');
        }
      }
    } else {
      // 3. Path basename match (e.g. "/tmp/apm-11-evidence/unit-test.log")
      const cleanPath = trimmed.split(/[?#]/)[0] ?? trimmed;
      const rawBase = (cleanPath.replace(/\\/g, '/').split('/').pop() ?? '').trim();
      if (rawBase) {
        for (let i = artifacts.length - 1; i >= 0; i--) {
          if (artifacts[i].filename === rawBase) {
            return buildMatchedEvidenceRef(rawRef, artifacts[i], 'basename');
          }
        }
        const lowerBase = rawBase.toLowerCase();
        const sanitizedBase = sanitizeRefFilenameCandidate(rawBase).toLowerCase();
        for (let i = artifacts.length - 1; i >= 0; i--) {
          const fnLower = artifacts[i].filename.toLowerCase();
          if (fnLower === lowerBase || (sanitizedBase && fnLower === sanitizedBase)) {
            return buildMatchedEvidenceRef(rawRef, artifacts[i], 'basename');
          }
        }
      }
    }
  }

  return {
    raw_ref: rawRef,
    matched: false,
    match_by: null,
    artifact_id: null,
    filename: null,
    kind: null,
    mime_type: null,
    size_bytes: null,
    sha256: null,
    is_image: false,
    is_text: false,
    url: null,
    download_url: null,
    attachment_url: null,
    content_url: null,
  };
}

/**
 * Resolves all unique `evidence_refs` referenced across `requirement_matrix` and `test_results`
 * of a Run report against the Run's uploaded `artifacts`, preserving 100% backward compatibility
 * for historical tasks that only contain local path strings.
 */
export function resolveRunEvidenceRefs(
  report: SubmitRunReportInput | null | undefined,
  artifacts: readonly ArtifactDTO[],
): Record<string, ResolvedEvidenceRef> {
  const out: Record<string, ResolvedEvidenceRef> = {};
  if (!report) return out;

  const refs: string[] = [];
  for (const item of report.requirement_matrix ?? []) {
    for (const ref of item.evidence_refs ?? []) {
      if (typeof ref === 'string' && ref.length > 0) {
        refs.push(ref);
      }
    }
  }
  for (const tr of report.test_results ?? []) {
    for (const ref of tr.evidence_refs ?? []) {
      if (typeof ref === 'string' && ref.length > 0) {
        refs.push(ref);
      }
    }
  }

  for (const ref of refs) {
    if (!Object.prototype.hasOwnProperty.call(out, ref)) {
      out[ref] = resolveEvidenceRef(ref, artifacts);
    }
  }
  return out;
}
