export interface ParsedTaskRoute {
  taskKey: string;
  projectId?: string;
}

function safeDecodeSegment(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw).trim();
    return decoded.length > 0 ? decoded : null;
  } catch {
    return null;
  }
}

/**
 * Parses standalone Ticket detail SPA routes:
 * - `/tasks/:key`
 * - `/projects/:projectId/tasks/:key`
 *
 * Never matches `/api/*` or `/mcp/*`.
 */
export function parseTaskRoute(pathname: string): ParsedTaskRoute | null {
  if (!pathname) return null;
  const clean = pathname.split(/[?#]/)[0] ?? '';
  if (
    clean === '/api' ||
    clean.startsWith('/api/') ||
    clean === '/mcp' ||
    clean.startsWith('/mcp/')
  ) {
    return null;
  }

  const directMatch = /^\/tasks\/([^/]+)\/?$/.exec(clean);
  if (directMatch?.[1]) {
    const key = safeDecodeSegment(directMatch[1]);
    if (!key) return null;
    return { taskKey: key.toUpperCase() };
  }

  const projectMatch = /^\/projects\/([^/]+)\/tasks\/([^/]+)\/?$/.exec(clean);
  if (projectMatch?.[1] && projectMatch?.[2]) {
    const projectId = safeDecodeSegment(projectMatch[1]);
    const key = safeDecodeSegment(projectMatch[2]);
    if (!projectId || !key) return null;
    return {
      projectId,
      taskKey: key.toUpperCase(),
    };
  }

  return null;
}

/**
 * Builds canonical standalone Ticket detail href supporting middle-click / right-click open in new tab.
 */
export function buildTaskHref(taskKey: string, projectId?: string): string {
  const normalizedKey = encodeURIComponent(taskKey.trim().toUpperCase());
  if (projectId && projectId.trim()) {
    return `/projects/${encodeURIComponent(projectId.trim())}/tasks/${normalizedKey}`;
  }
  return `/tasks/${normalizedKey}`;
}

export interface ClickModifierLike {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  defaultPrevented?: boolean;
}

/**
 * Returns true only for unmodified primary (left) mouse clicks, allowing middle-click,
 * Cmd/Ctrl+click, Shift+click, and context-menu "Open in New Tab" to use native browser behavior.
 */
export function isPlainLeftClick(e: ClickModifierLike): boolean {
  return (
    !e.defaultPrevented &&
    e.button === 0 &&
    !e.metaKey &&
    !e.ctrlKey &&
    !e.shiftKey &&
    !e.altKey
  );
}

export interface HighlightSegment {
  text: string;
  matched: boolean;
}

/**
 * Splits a log line into plain and case-insensitive matched segments without regex escaping pitfalls
 * or `dangerouslySetInnerHTML`.
 */
export function splitHighlightSegments(
  lineText: string,
  query?: string | null,
): HighlightSegment[] {
  if (!lineText) return [];
  const needle = query ? query : '';
  if (!needle) {
    return [{ text: lineText, matched: false }];
  }

  const lowerText = lineText.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  const nLen = lowerNeedle.length;
  if (nLen === 0) {
    return [{ text: lineText, matched: false }];
  }

  const segments: HighlightSegment[] = [];
  let cursor = 0;

  while (cursor < lineText.length) {
    const hit = lowerText.indexOf(lowerNeedle, cursor);
    if (hit === -1) {
      segments.push({ text: lineText.slice(cursor), matched: false });
      break;
    }
    if (hit > cursor) {
      segments.push({ text: lineText.slice(cursor, hit), matched: false });
    }
    segments.push({ text: lineText.slice(hit, hit + nLen), matched: true });
    cursor = hit + nLen;
  }

  return segments;
}
