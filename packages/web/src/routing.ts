export type WorkbenchId = 'product' | 'test_hub';
export type TestHubSection = 'runs' | 'human_queue' | 'suites';
export type ProductNavView =
  | 'cockpit'
  | 'conversations'
  | 'pipelines'
  | 'submissions'
  | 'analytics'
  | 'device_test'
  | 'context'
  | 'project_config'
  | 'global_skills'
  | 'users'
  | 'tokens'
  | 'webhooks';

export interface ParsedTaskRoute {
  taskKey: string;
  projectId?: string;
}

export type ParsedAppRoute =
  | { workbench: 'product'; view: 'workspace' }
  | { workbench: 'product'; view: 'knowledge' }
  | { workbench: 'product'; view: 'conversations'; topicId?: string }
  | { workbench: 'product'; view: 'pipelines' }
  | { workbench: 'product'; view: 'project_config' }
  | { workbench: 'product'; view: 'global_skills'; skillSlug?: string }
  | { workbench: 'product'; view: 'submissions' }
  | { workbench: 'product'; view: 'analytics' }
  | { workbench: 'product'; view: 'device_test' }
  | { workbench: 'product'; view: 'users' }
  | { workbench: 'product'; view: 'tokens' }
  | { workbench: 'product'; view: 'webhooks' }
  | { workbench: 'product'; view: 'task_detail'; taskKey: string; projectId?: string }
  | { workbench: 'test_hub'; section: 'runs'; testTaskId?: string }
  | { workbench: 'test_hub'; section: 'human_queue' }
  | { workbench: 'test_hub'; section: 'suites'; suiteId?: string };

const UUID_LIKE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function safeDecodeSegment(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw).trim();
    return decoded.length > 0 ? decoded : null;
  } catch {
    return null;
  }
}

export function isProtectedServerPath(pathname: string): boolean {
  const clean = (pathname || '').split(/[?#]/)[0] ?? '';
  return (
    clean === '/api' ||
    clean.startsWith('/api/') ||
    clean === '/mcp' ||
    clean.startsWith('/mcp/')
  );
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
  if (isProtectedServerPath(clean)) {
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
 * Parses top-level unified navigation SPA routes (backward-compatible with APM-16 Scheme A):
 * - Standalone top-level modules: `/knowledge`, `/pipelines`, `/project-config`
 * - Product Workbench: `/`, `/workspace`, `/workspace/*`, `/submissions`, `/device-test`,
 *   `/users`, `/tokens`, `/webhooks`, `/tasks/:key`, `/projects/:projectId/tasks/:key`
 * - Test Hub: `/test-hub`, `/test-hub/runs`, `/test-hub/runs/:testTaskId`,
 *   `/test-hub/human-queue`, `/test-hub/suites`, `/test-hub/suites/:suiteId`
 *
 * Never matches `/api/*` or `/mcp/*` (returns `null`).
 */
export function parseAppRoute(pathname: string): ParsedAppRoute | null {
  const clean = (pathname || '/').split(/[?#]/)[0] || '/';
  if (isProtectedServerPath(clean)) {
    return null;
  }

  const taskRoute = parseTaskRoute(clean);
  if (taskRoute) {
    return {
      workbench: 'product',
      view: 'task_detail',
      taskKey: taskRoute.taskKey,
      ...(taskRoute.projectId ? { projectId: taskRoute.projectId } : {}),
    };
  }

  if (clean === '/test-hub' || clean === '/test-hub/') {
    return { workbench: 'test_hub', section: 'runs' };
  }

  if (clean.startsWith('/test-hub/')) {
    if (/^\/test-hub\/human-queue\/?$/.test(clean)) {
      return { workbench: 'test_hub', section: 'human_queue' };
    }

    if (/^\/test-hub\/runs\/?$/.test(clean)) {
      return { workbench: 'test_hub', section: 'runs' };
    }

    const runDetailMatch = /^\/test-hub\/runs\/([^/]+)\/?$/.exec(clean);
    if (runDetailMatch?.[1]) {
      const decoded = safeDecodeSegment(runDetailMatch[1]);
      if (decoded) {
        const normalized = UUID_LIKE_RE.test(decoded) ? decoded : decoded.toUpperCase();
        return { workbench: 'test_hub', section: 'runs', testTaskId: normalized };
      }
      return { workbench: 'test_hub', section: 'runs' };
    }

    if (/^\/test-hub\/suites\/?$/.test(clean)) {
      return { workbench: 'test_hub', section: 'suites' };
    }

    const suiteDetailMatch = /^\/test-hub\/suites\/([^/]+)\/?$/.exec(clean);
    if (suiteDetailMatch?.[1]) {
      const decoded = safeDecodeSegment(suiteDetailMatch[1]);
      if (decoded) {
        return { workbench: 'test_hub', section: 'suites', suiteId: decoded };
      }
      return { workbench: 'test_hub', section: 'suites' };
    }

    // Unknown /test-hub/* subpath falls back cleanly to Test Hub runs dashboard
    return { workbench: 'test_hub', section: 'runs' };
  }

  if (/^\/knowledge(?:\/.*)?$/.test(clean)) {
    return { workbench: 'product', view: 'knowledge' };
  }

  if (clean === '/conversations' || clean === '/conversations/') {
    return { workbench: 'product', view: 'conversations' };
  }

  const conversationTopicMatch = /^\/conversations\/([^/]+)\/?$/.exec(clean);
  if (conversationTopicMatch?.[1]) {
    const decoded = safeDecodeSegment(conversationTopicMatch[1]);
    if (decoded) {
      return { workbench: 'product', view: 'conversations', topicId: decoded };
    }
    return { workbench: 'product', view: 'conversations' };
  }

  if (/^\/conversations\/.*$/.test(clean)) {
    return { workbench: 'product', view: 'conversations' };
  }

  if (/^\/pipelines(?:\/.*)?$/.test(clean)) {
    return { workbench: 'product', view: 'pipelines' };
  }

  if (/^\/project-config(?:\/.*)?$/.test(clean)) {
    return { workbench: 'product', view: 'project_config' };
  }

  if (clean === '/global-skills' || clean === '/global-skills/') {
    return { workbench: 'product', view: 'global_skills' };
  }

  const globalSkillMatch = /^\/global-skills\/([^/]+)\/?$/.exec(clean);
  if (globalSkillMatch?.[1]) {
    const decoded = safeDecodeSegment(globalSkillMatch[1]);
    if (decoded) {
      return { workbench: 'product', view: 'global_skills', skillSlug: decoded };
    }
    return { workbench: 'product', view: 'global_skills' };
  }

  if (/^\/global-skills\/.*$/.test(clean)) {
    return { workbench: 'product', view: 'global_skills' };
  }

  if (/^\/submissions(?:\/.*)?$/.test(clean)) {
    return { workbench: 'product', view: 'submissions' };
  }

  if (/^\/analytics(?:\/.*)?$/.test(clean)) {
    return { workbench: 'product', view: 'analytics' };
  }

  if (/^\/device-test(?:\/.*)?$/.test(clean)) {
    return { workbench: 'product', view: 'device_test' };
  }

  if (/^\/users(?:\/.*)?$/.test(clean)) {
    return { workbench: 'product', view: 'users' };
  }

  if (/^\/tokens(?:\/.*)?$/.test(clean)) {
    return { workbench: 'product', view: 'tokens' };
  }

  if (/^\/(?:settings\/)?webhooks(?:\/.*)?$/.test(clean)) {
    return { workbench: 'product', view: 'webhooks' };
  }

  return { workbench: 'product', view: 'workspace' };
}

/**
 * Builds canonical Product Workbench root href.
 */
export function buildProductHref(): string {
  return '/';
}

/**
 * Builds canonical Project Knowledge Base href.
 */
export function buildKnowledgeHref(): string {
  return '/knowledge';
}

/**
 * Builds canonical Project Conversations Archive href (`/conversations` or `/conversations/:topicId`).
 */
export function buildConversationsHref(topicId?: string | null): string {
  const clean = topicId?.trim();
  if (clean) {
    return `/conversations/${encodeURIComponent(clean)}`;
  }
  return '/conversations';
}

/**
 * Builds canonical Workflow Pipelines Memory Pool href.
 */
export function buildPipelinesHref(): string {
  return '/pipelines';
}

/**
 * Builds canonical Project Config href.
 */
export function buildProjectConfigHref(): string {
  return '/project-config';
}

/**
 * Builds canonical Global Skills Center href (`/global-skills` or `/global-skills/:slug`).
 */
export function buildGlobalSkillsHref(slug?: string | null): string {
  const clean = slug?.trim();
  if (clean) {
    return `/global-skills/${encodeURIComponent(clean)}`;
  }
  return '/global-skills';
}

/**
 * Builds canonical Efficiency & Cost Analytics href.
 */
export function buildAnalyticsHref(): string {
  return '/analytics';
}

/**
 * Builds canonical SPA href for any product/top-level nav view.
 */
export function buildProductSectionHref(nav: ProductNavView): string {
  switch (nav) {
    case 'context':
      return '/knowledge';
    case 'conversations':
      return '/conversations';
    case 'pipelines':
      return '/pipelines';
    case 'project_config':
      return '/project-config';
    case 'global_skills':
      return '/global-skills';
    case 'submissions':
      return '/submissions';
    case 'analytics':
      return '/analytics';
    case 'device_test':
      return '/device-test';
    case 'users':
      return '/users';
    case 'tokens':
      return '/tokens';
    case 'webhooks':
      return '/webhooks';
    case 'cockpit':
    default:
      return '/';
  }
}

/**
 * Builds canonical Test Hub Workbench section href.
 */
export function buildTestHubHref(section: TestHubSection = 'runs'): string {
  switch (section) {
    case 'human_queue':
      return '/test-hub/human-queue';
    case 'suites':
      return '/test-hub/suites';
    case 'runs':
    default:
      return '/test-hub/runs';
  }
}

/**
 * Builds canonical Test Hub Run detail deep-link href (`/test-hub/runs/:testTaskId`).
 */
export function buildTestRunHref(testTaskId: string): string {
  const trimmed = testTaskId.trim();
  const normalized = UUID_LIKE_RE.test(trimmed) ? trimmed : trimmed.toUpperCase();
  return `/test-hub/runs/${encodeURIComponent(normalized)}`;
}

/**
 * Builds canonical Test Hub Suite detail deep-link href (`/test-hub/suites/:suiteId`).
 */
export function buildTestSuiteHref(suiteId: string): string {
  return `/test-hub/suites/${encodeURIComponent(suiteId.trim())}`;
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
