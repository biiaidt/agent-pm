import {
  getFilenameExt,
  isSafeInlineImageArtifact,
  isTextArtifact,
  normalizeBaseMime,
  resolveArtifactMimeType,
  type ArtifactContentResponse,
  type HumanExecutionArtifactDTO,
  type TestArtifactDTO,
  type TestArtifactKind,
  type WaitingHumanExecutionDTO,
} from '@agent-pm/shared';

export type HumanArtifactCategory = 'image' | 'text' | 'binary';

export interface ResolvedHumanArtifact {
  id: string;
  filename: string;
  kind: TestArtifactKind;
  mime_type: string;
  size_bytes: number | null;
  download_url: string;
  attachment_url: string;
  content_url: string | null;
  category: HumanArtifactCategory;
  typeLabel: string;
}

export interface GroupedHumanArtifacts {
  all: ResolvedHumanArtifact[];
  images: ResolvedHumanArtifact[];
  texts: ResolvedHumanArtifact[];
  binaries: ResolvedHumanArtifact[];
}

export function toAttachmentDownloadUrl(downloadUrl: string): string {
  if (!downloadUrl) return '#';
  if (/[?&]download=(?:1|true)(?:&|$)/i.test(downloadUrl)) {
    return downloadUrl;
  }
  return `${downloadUrl}${downloadUrl.includes('?') ? '&' : '?'}download=1`;
}

/**
 * Classifies a human-queue attachment strictly by its real MIME type and filename.
 *
 * Rules (APM-34 AC-2):
 * 1. Only safe raster `image/*` attachments (`image/png`, `image/jpeg`, `image/webp`,
 *    `image/gif`, `image/bmp`, `image/avif`) are classified as `'image'`.
 *    SVG (`image/svg+xml`) and non-image MIME types are NEVER forced into `<img>`.
 * 2. `text/plain`, `text/markdown`, `application/json` and other text/log formats are `'text'`.
 * 3. Everything else (`.apk`, `.ipa`, `.exe`, `.dmg`, `.zip`, `.pdf`, videos, unknown binary)
 *    is `'binary'`.
 */
export function classifyHumanArtifact(
  filename: string,
  mimeType?: string | null,
  kind?: TestArtifactKind | string | null,
): HumanArtifactCategory {
  const ext = getFilenameExt(filename);
  const rawBase = normalizeBaseMime(mimeType);
  const resolvedMime = resolveArtifactMimeType(filename, rawBase || undefined);

  // Never render SVG inline as an <img> in human queue cards (XSS defense / attachment only).
  if (ext === '.svg' || ext === '.svgz' || resolvedMime === 'image/svg+xml') {
    return 'binary';
  }

  // Strictly require an image/* MIME type (resolved from declared MIME or unambiguous image ext).
  if (
    resolvedMime.startsWith('image/') &&
    (isSafeInlineImageArtifact(filename, resolvedMime) ||
      resolvedMime === 'image/bmp' ||
      resolvedMime === 'image/avif')
  ) {
    return 'image';
  }

  const mappedKind = kind === 'log' || kind === 'report_json' ? 'test_log' : 'other';
  if (
    resolvedMime.startsWith('text/') ||
    resolvedMime === 'application/json' ||
    isTextArtifact(filename, resolvedMime, mappedKind)
  ) {
    return 'text';
  }

  return 'binary';
}

export function getHumanArtifactTypeLabel(
  filename: string,
  mimeType: string,
  category: HumanArtifactCategory,
): string {
  const ext = getFilenameExt(filename);
  const baseMime = normalizeBaseMime(mimeType);

  if (category === 'image') {
    if (ext === '.png' || baseMime === 'image/png') return 'PNG 图片';
    if (ext === '.jpg' || ext === '.jpeg' || baseMime === 'image/jpeg') return 'JPEG 图片';
    if (ext === '.webp' || baseMime === 'image/webp') return 'WebP 图片';
    if (ext === '.gif' || baseMime === 'image/gif') return 'GIF 动图';
    return '图片附件';
  }

  if (category === 'text') {
    if (ext === '.md' || ext === '.markdown' || baseMime === 'text/markdown') {
      return 'Markdown 文档';
    }
    if (ext === '.json' || baseMime === 'application/json') {
      return 'JSON 数据';
    }
    if (ext === '.log' || ext === '.trace' || ext === '.crash' || ext === '.ips') {
      return '日志文件';
    }
    if (ext === '.csv' || ext === '.tsv' || baseMime === 'text/csv') {
      return '表格文本';
    }
    if (ext === '.yaml' || ext === '.yml' || baseMime.includes('yaml')) {
      return 'YAML 配置';
    }
    if (ext === '.xml' || baseMime.includes('xml')) {
      return 'XML 文档';
    }
    return '纯文本文件';
  }

  if (ext === '.apk' || ext === '.aab' || baseMime === 'application/vnd.android.package-archive') {
    return 'Android 安装包';
  }
  if (ext === '.ipa') return 'iOS 安装包';
  if (ext === '.exe' || ext === '.msi') return 'Windows 安装包';
  if (ext === '.dmg' || ext === '.pkg' || baseMime === 'application/x-apple-diskimage') {
    return 'macOS 安装包';
  }
  if (ext === '.zip' || ext === '.tar' || ext === '.gz' || ext === '.tgz' || ext === '.7z' || ext === '.rar') {
    return '压缩包';
  }
  if (ext === '.pdf' || baseMime === 'application/pdf') return 'PDF 文档';
  if (baseMime.startsWith('video/') || ['.mp4', '.webm', '.mov', '.mkv'].includes(ext)) {
    return '视频录像';
  }
  if (ext === '.svg' || ext === '.svgz' || baseMime === 'image/svg+xml') {
    return 'SVG 矢量图';
  }
  return '二进制附件';
}

function buildResolvedFromMeta(
  meta: Pick<
    HumanExecutionArtifactDTO | TestArtifactDTO,
    'id' | 'filename' | 'kind' | 'mime_type' | 'size_bytes' | 'download_url'
  > & { content_url?: string | null },
): ResolvedHumanArtifact {
  const filename = meta.filename || `attachment-${meta.id.slice(0, 8)}`;
  const mimeType = resolveArtifactMimeType(filename, meta.mime_type);
  const category = classifyHumanArtifact(filename, mimeType, meta.kind);
  const downloadUrl = meta.download_url || `/api/test-artifacts/${meta.id}`;
  const contentUrl =
    category === 'text'
      ? meta.content_url ?? `${downloadUrl}/content`
      : null;

  return {
    id: meta.id,
    filename,
    kind: meta.kind,
    mime_type: mimeType,
    size_bytes: typeof meta.size_bytes === 'number' && Number.isFinite(meta.size_bytes)
      ? meta.size_bytes
      : null,
    download_url: downloadUrl,
    attachment_url: toAttachmentDownloadUrl(downloadUrl),
    content_url: contentUrl,
    category,
    typeLabel: getHumanArtifactTypeLabel(filename, mimeType, category),
  };
}

function extractFilenameFromUrl(url: string): string {
  const withoutQuery = url.split('?')[0]?.split('#')[0] ?? '';
  const tail = withoutQuery.split('/').pop() ?? '';
  if (!tail || !tail.includes('.')) return '';
  try {
    return decodeURIComponent(tail);
  } catch {
    return tail;
  }
}

/**
 * Resolves all attachments for a waiting human execution item into categorized
 * `images`, `texts`, and `binaries` buckets.
 *
 * - Prefers structured `item.artifacts` returned by `GET /api/test-hub/human-queue`,
 *   `get_human_test_queue`, and `waiting_human_executions`.
 * - Falls back to `artifactsById` (from parent run status) for any ID not yet present.
 * - For legacy payloads that only carry bare `artifact_urls` with no metadata,
 *   NEVER fabricates `human-step-*.png` and NEVER forces unknown URLs into `<img>`;
 *   unknown bare URLs safely degrade to downloadable binary cards.
 */
export function resolveHumanTaskArtifacts(
  item: Pick<
    WaitingHumanExecutionDTO,
    'artifacts' | 'waiting_artifact_ids' | 'artifact_ids' | 'artifact_urls'
  >,
  artifactsById?: ReadonlyMap<string, TestArtifactDTO>,
): GroupedHumanArtifacts {
  const all: ResolvedHumanArtifact[] = [];
  const seenKeys = new Set<string>();

  const pushUnique = (art: ResolvedHumanArtifact) => {
    const key = art.id || art.download_url;
    if (seenKeys.has(key) || seenKeys.has(art.download_url)) return;
    seenKeys.add(key);
    seenKeys.add(art.download_url);
    all.push(art);
  };

  // 1. Primary source: structured metadata directly on WaitingHumanExecutionDTO
  const structuredById = new Map<string, HumanExecutionArtifactDTO>();
  if (Array.isArray(item.artifacts)) {
    for (const art of item.artifacts) {
      if (art?.id) {
        structuredById.set(art.id, art);
      }
    }
  }

  const orderedIds =
    item.waiting_artifact_ids && item.waiting_artifact_ids.length > 0
      ? item.waiting_artifact_ids
      : item.artifact_ids ?? [];

  for (const artId of orderedIds) {
    const structured = structuredById.get(artId);
    if (structured) {
      pushUnique(buildResolvedFromMeta(structured));
      continue;
    }
    const fromRunMap = artifactsById?.get(artId);
    if (fromRunMap) {
      pushUnique(buildResolvedFromMeta(fromRunMap));
    }
  }

  // Include any structured artifact entries whose IDs were not in orderedIds
  if (Array.isArray(item.artifacts)) {
    for (const art of item.artifacts) {
      if (art?.id) {
        pushUnique(buildResolvedFromMeta(art));
      }
    }
  }

  // 2. Safe legacy fallback for bare artifact_urls without metadata (never fake PNG)
  const urls = item.artifact_urls ?? [];
  urls.forEach((url, idx) => {
    if (!url || seenKeys.has(url)) return;
    const candidateId = orderedIds[idx] ?? `url-${idx + 1}`;
    if (seenKeys.has(candidateId)) return;

    const inferredName = extractFilenameFromUrl(url);
    const filename = inferredName || `attachment-${idx + 1}`;
    const mimeType = inferredName
      ? resolveArtifactMimeType(inferredName, undefined)
      : 'application/octet-stream';
    const category = inferredName
      ? classifyHumanArtifact(inferredName, mimeType, 'other')
      : 'binary';

    pushUnique({
      id: candidateId,
      filename,
      kind: 'other',
      mime_type: mimeType,
      size_bytes: null,
      download_url: url,
      attachment_url: toAttachmentDownloadUrl(url),
      content_url: category === 'text' ? `${url}/content` : null,
      category,
      typeLabel: getHumanArtifactTypeLabel(filename, mimeType, category),
    });
  });

  const images: ResolvedHumanArtifact[] = [];
  const texts: ResolvedHumanArtifact[] = [];
  const binaries: ResolvedHumanArtifact[] = [];

  for (const art of all) {
    if (art.category === 'image') images.push(art);
    else if (art.category === 'text') texts.push(art);
    else binaries.push(art);
  }

  return { all, images, texts, binaries };
}

export function formatArtifactLinesPreview(res: ArtifactContentResponse): string {
  return res.lines.map((line) => line.text).join('\n');
}
