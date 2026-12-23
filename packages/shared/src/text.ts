/**
 * Convert a Markdown task description into a clean, single-block plain-text
 * summary suitable for lightweight 2-3 line task previews.
 */
export function summarizeTaskDescription(
  description: string | null | undefined,
  maxLength = 240,
): string {
  if (!description) return '';

  const normalized = description.replace(/\r\n?/g, '\n').trim();
  if (!normalized) return '';

  // Remove fenced code block markers while keeping concise code content
  const lines = normalized.split('\n');
  const cleanedSegments: Array<{ text: string; isHeading: boolean }> = [];
  let inFence = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (/^```|^~~~/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (!trimmed) continue;
    // Skip horizontal rules
    if (!inFence && /^[-*_]{3,}$/.test(trimmed)) continue;

    let line = trimmed;
    let isHeading = false;

    if (!inFence) {
      if (/^#{1,6}\s+/.test(line)) {
        isHeading = true;
        line = line.replace(/^#{1,6}\s+/, '').replace(/\s+#+\s*$/, '');
      }
      // Strip blockquote, list bullets, ordered list prefixes, checkboxes
      line = line
        .replace(/^(?:>\s*)+/, '')
        .replace(/^[-*+]\s+/, '')
        .replace(/^\d+\.\s+/, '')
        .replace(/^\[[ xX]\]\s+/, '');

      // Strip inline markdown syntax while preserving identifiers like active_runs
      line = line
        .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/__([^_]+)__/g, '$1')
        .replace(/~~([^~]+)~~/g, '$1')
        .replace(/\*([^*\n]+)\*/g, '$1')
        .replace(/(^|[^\w])_([^_\n]+)_(?=[^\w]|$)/g, '$1$2');
    }

    line = line.replace(/\s+/g, ' ').trim();
    if (!line) continue;
    cleanedSegments.push({ text: line, isHeading });
  }

  if (cleanedSegments.length === 0) return '';

  const parts: string[] = [];
  for (let i = 0; i < cleanedSegments.length; i++) {
    const seg = cleanedSegments[i];
    const hasNext = i < cleanedSegments.length - 1;
    if (seg.isHeading && hasNext && !/[。！？；：:,.!?]$/.test(seg.text)) {
      parts.push(`${seg.text}：`);
    } else {
      parts.push(seg.text);
    }
  }

  const joined = parts.join(' ').replace(/\s+：/g, '：').replace(/：\s+/g, '：').trim();
  if (joined.length <= maxLength) return joined;

  return `${joined.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}
