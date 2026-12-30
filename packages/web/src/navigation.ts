import type {
  ParsedAppRoute,
  ProductNavView,
  TestHubSection,
  WorkbenchId,
} from './routing';

export const TOP_LEVEL_NAV_MODULES = [
  'knowledge',
  'conversations',
  'pipelines',
  'product',
  'test_hub',
  'project_config',
] as const;

export type TopLevelNavModuleId = (typeof TOP_LEVEL_NAV_MODULES)[number];
export type NavGroupId = 'product' | 'test_hub';

export type ActiveNavLeafId =
  | 'knowledge'
  | 'conversations'
  | 'pipelines'
  | 'project_config'
  | 'global_skills'
  | 'cockpit'
  | 'device_test'
  | 'submissions'
  | 'analytics'
  | 'users'
  | 'tokens'
  | 'webhooks'
  | 'test_runs'
  | 'test_human_queue'
  | 'test_suites';

export type ProductSubNavLeafId =
  | 'cockpit'
  | 'device_test'
  | 'submissions'
  | 'analytics';

export const FOOTER_ADMIN_NAV_ITEMS = ['users', 'tokens', 'webhooks'] as const;
export type FooterAdminNavLeafId = (typeof FOOTER_ADMIN_NAV_ITEMS)[number];

export const FOOTER_SYSTEM_NAV_ITEMS = [
  'global_skills',
  'users',
  'tokens',
  'webhooks',
] as const;
export type FooterSystemNavLeafId = (typeof FOOTER_SYSTEM_NAV_ITEMS)[number];

export interface NavExpandedState {
  product: boolean;
  test_hub: boolean;
}

export interface TestHubHumanBadgePlacement {
  showOnGroupHeader: boolean;
  showOnHumanQueueChild: boolean;
  count: number;
}

/**
 * Maps a parsed SPA route to the initial ProductNavView state.
 */
export function getProductNavFromRoute(route: ParsedAppRoute): ProductNavView {
  if (route.workbench !== 'product') {
    return 'cockpit';
  }
  switch (route.view) {
    case 'knowledge':
      return 'context';
    case 'conversations':
      return 'conversations';
    case 'pipelines':
      return 'pipelines';
    case 'project_config':
      return 'project_config';
    case 'global_skills':
      return 'global_skills';
    case 'submissions':
      return 'submissions';
    case 'analytics':
      return 'analytics';
    case 'device_test':
      return 'device_test';
    case 'users':
      return 'users';
    case 'tokens':
      return 'tokens';
    case 'webhooks':
      return 'webhooks';
    case 'task_detail':
    case 'workspace':
    default:
      return 'cockpit';
  }
}

/**
 * Resolves the single active leaf item in the unified 5-module navigation tree.
 * Guarantees exactly one active item at any time (never double-highlights parent + child).
 */
export function resolveActiveNavLeaf(params: {
  workbench: WorkbenchId;
  productNav: ProductNavView;
  routeTaskKey: string | null;
  testHubSection: TestHubSection;
}): ActiveNavLeafId {
  const { workbench, productNav, routeTaskKey, testHubSection } = params;
  if (workbench === 'test_hub') {
    switch (testHubSection) {
      case 'human_queue':
        return 'test_human_queue';
      case 'suites':
        return 'test_suites';
      case 'runs':
      default:
        return 'test_runs';
    }
  }

  if (routeTaskKey) {
    if (productNav === 'device_test') return 'device_test';
    if (productNav === 'analytics') return 'analytics';
    return 'cockpit';
  }

  switch (productNav) {
    case 'context':
      return 'knowledge';
    case 'conversations':
      return 'conversations';
    case 'pipelines':
      return 'pipelines';
    case 'project_config':
      return 'project_config';
    case 'global_skills':
      return 'global_skills';
    case 'device_test':
      return 'device_test';
    case 'submissions':
      return 'submissions';
    case 'analytics':
      return 'analytics';
    case 'users':
      return 'users';
    case 'tokens':
      return 'tokens';
    case 'webhooks':
      return 'webhooks';
    case 'cockpit':
    default:
      return 'cockpit';
  }
}

/**
 * Returns the collapsible parent group that owns the given leaf, or `null` for
 * standalone top-level modules (`knowledge`, `conversations`, `pipelines`, `project_config`) and
 * bottom-left / global entries (`global_skills`, `users`, `tokens`, `webhooks`).
 */
export function resolveParentGroupForLeaf(
  leaf: ActiveNavLeafId,
): NavGroupId | null {
  switch (leaf) {
    case 'knowledge':
    case 'conversations':
    case 'pipelines':
    case 'project_config':
    case 'global_skills':
    case 'users':
    case 'tokens':
    case 'webhooks':
      return null;
    case 'cockpit':
    case 'device_test':
    case 'submissions':
    case 'analytics':
      return 'product';
    case 'test_runs':
    case 'test_human_queue':
    case 'test_suites':
      return 'test_hub';
  }
}

/**
 * Resolves the parent group for a parsed SPA route (used on initial load / F5 / popstate).
 */
export function resolveParentGroupForRoute(
  route: ParsedAppRoute,
): NavGroupId | null {
  if (route.workbench === 'test_hub') {
    return 'test_hub';
  }
  if (
    route.view === 'knowledge' ||
    route.view === 'conversations' ||
    route.view === 'pipelines' ||
    route.view === 'project_config' ||
    route.view === 'global_skills' ||
    route.view === 'users' ||
    route.view === 'tokens' ||
    route.view === 'webhooks'
  ) {
    return null;
  }
  return 'product';
}

/**
 * Computes initial expand/collapse state for the two collapsible groups.
 * Both groups start expanded so the full 4-module hierarchy is immediately discoverable
 * and deep-linked routes always have their parent group expanded on first paint.
 */
export function getInitialExpandedGroups(
  route: ParsedAppRoute,
): NavExpandedState {
  const activeGroup = resolveParentGroupForRoute(route);
  return {
    product: activeGroup === 'product' ? true : true,
    test_hub: activeGroup === 'test_hub' ? true : true,
  };
}

/**
 * Auto-expands the target parent group on route/deep-link navigation while preserving
 * the user's manual expand/collapse preference for the other group.
 * Returns the exact same object reference when no change is needed.
 */
export function reconcileExpandedGroupsOnLeaf(
  prev: NavExpandedState,
  leaf: ActiveNavLeafId,
): NavExpandedState {
  const parentGroup = resolveParentGroupForLeaf(leaf);
  if (!parentGroup || prev[parentGroup]) {
    return prev;
  }
  return {
    ...prev,
    [parentGroup]: true,
  };
}

/**
 * Toggles a single collapsible navigation group without affecting the other group.
 */
export function toggleExpandedGroup(
  prev: NavExpandedState,
  group: NavGroupId,
): NavExpandedState {
  return {
    ...prev,
    [group]: !prev[group],
  };
}

/**
 * Enforces the mutually-exclusive Test Hub interactive task (waiting human) badge rule:
 * - count === 0: hidden on both parent group header and child human-queue item.
 * - count > 0 && expanded: shown ONLY on child "待人工配合" item (NOT on parent "测试中心").
 * - count > 0 && collapsed: shown ONLY on parent "测试中心" group header.
 */
export function computeTestHubHumanBadgePlacement(
  waitingHumanCount: number,
  isTestHubExpanded: boolean,
): TestHubHumanBadgePlacement {
  const count = Number.isFinite(waitingHumanCount)
    ? Math.max(0, Math.floor(waitingHumanCount))
    : 0;
  if (count <= 0) {
    return {
      showOnGroupHeader: false,
      showOnHumanQueueChild: false,
      count: 0,
    };
  }
  return {
    showOnGroupHeader: !isTestHubExpanded,
    showOnHumanQueueChild: isTestHubExpanded,
    count,
  };
}

/**
 * Mobile bottom-bar Test Hub badge helper:
 * Shows count on the bottom-bar "测试中心" tab when there are active waiting-human items
 * and the user is NOT currently inside Test Hub (inside Test Hub, the secondary sub-nav
 * strip surfaces the badge directly on "待人工配合").
 */
export function computeMobileBottomTestHubBadge(
  waitingHumanCount: number,
  isInTestHub: boolean,
): number {
  const count = Number.isFinite(waitingHumanCount)
    ? Math.max(0, Math.floor(waitingHumanCount))
    : 0;
  if (count <= 0 || isInTestHub) return 0;
  return count;
}

/**
 * Returns visible secondary navigation items under "产品研发台".
 * System admin items (`users`, `tokens`, `webhooks`) are placed in the bottom-left footer
 * adjacent to the user profile section (APM-37 & APM-43), never inside "产品研发台".
 */
export function getVisibleProductSubItems(
  _isAdmin?: boolean,
): readonly ProductSubNavLeafId[] {
  return ['cockpit', 'device_test', 'submissions', 'analytics'] as const;
}

/**
 * Returns visible bottom-left footer admin navigation items adjacent to user info (APM-37 & APM-43).
 * Strictly visible to `admin` role and hidden for `member`.
 */
export function getVisibleFooterAdminNavItems(
  isAdmin: boolean,
): readonly FooterAdminNavLeafId[] {
  return isAdmin ? FOOTER_ADMIN_NAV_ITEMS : [];
}

/**
 * Returns visible bottom-left footer system entries in strict display order (APM-45):
 * 全局 Skill -> 成员管理 -> 接入与 Token -> Webhook 设置 (immediately above user info).
 * `global_skills` is visible to both `admin` and `member` (with RBAC inside the view).
 */
export function getVisibleFooterSystemNavItems(
  isAdmin: boolean,
  canManageWebhooks = isAdmin,
): readonly FooterSystemNavLeafId[] {
  const items: FooterSystemNavLeafId[] = ['global_skills'];
  if (isAdmin) {
    items.push('users', 'tokens');
  }
  if (isAdmin || canManageWebhooks) {
    items.push('webhooks');
  }
  return items;
}
