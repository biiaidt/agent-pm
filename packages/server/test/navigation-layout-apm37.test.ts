import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  FOOTER_ADMIN_NAV_ITEMS,
  TOP_LEVEL_NAV_MODULES,
  computeTestHubHumanBadgePlacement,
  getInitialExpandedGroups,
  getProductNavFromRoute,
  getVisibleFooterAdminNavItems,
  getVisibleProductSubItems,
  reconcileExpandedGroupsOnLeaf,
  resolveActiveNavLeaf,
  resolveParentGroupForLeaf,
  resolveParentGroupForRoute,
} from '../../web/src/navigation.js';
import {
  buildProductSectionHref,
  parseAppRoute,
} from '../../web/src/routing.js';

describe('APM-37: Relocate Users & Tokens out of Product Workbench into bottom-left sidebar footer', () => {
  it('AC-1: Product Workbench sub-menu strictly contains only core R&D views and excludes users & tokens for all roles', () => {
    for (const isAdmin of [true, false]) {
      const items = [...getVisibleProductSubItems(isAdmin)];
      assert.deepEqual(items, ['cockpit', 'device_test', 'submissions', 'analytics']);
      assert.equal(items.includes('users' as never), false);
      assert.equal(items.includes('tokens' as never), false);
    }
  });

  it('AC-2: Footer admin nav exposes users, tokens & webhooks exclusively to admin and strictly hides them for member', () => {
    assert.deepEqual([...FOOTER_ADMIN_NAV_ITEMS], ['users', 'tokens', 'webhooks']);
    assert.deepEqual([...getVisibleFooterAdminNavItems(true)], ['users', 'tokens', 'webhooks']);
    assert.deepEqual([...getVisibleFooterAdminNavItems(false)], []);
  });

  it('AC-3: Selecting /users or /tokens activates only that footer leaf, has null parent group, and never force-expands collapsed Product Workbench', () => {
    for (const view of ['users', 'tokens'] as const) {
      const parsed = parseAppRoute(buildProductSectionHref(view));
      assert.deepEqual(parsed, { workbench: 'product', view });
      assert.equal(getProductNavFromRoute(parsed!), view);

      const activeLeaf = resolveActiveNavLeaf({
        workbench: 'product',
        productNav: view,
        routeTaskKey: null,
        testHubSection: 'runs',
      });
      assert.equal(activeLeaf, view);
      assert.equal(resolveParentGroupForLeaf(activeLeaf), null);
      assert.equal(resolveParentGroupForRoute(parsed!), null);

      // Collapsed Product Workbench stays collapsed when opening users or tokens
      const collapsed = { product: false, test_hub: false };
      assert.equal(
        reconcileExpandedGroupsOnLeaf(collapsed, activeLeaf),
        collapsed,
      );
      assert.deepEqual(reconcileExpandedGroupsOnLeaf(collapsed, activeLeaf), {
        product: false,
        test_hub: false,
      });
    }
  });

  it('AC-4: Preserves top-level module ordering, initial expand state, and Test Hub mutually-exclusive human badge', () => {
    assert.deepEqual([...TOP_LEVEL_NAV_MODULES], [
      'knowledge',
      'conversations',
      'pipelines',
      'product',
      'test_hub',
      'project_config',
    ]);
    assert.deepEqual(getInitialExpandedGroups({ workbench: 'product', view: 'users' }), {
      product: true,
      test_hub: true,
    });
    assert.deepEqual(computeTestHubHumanBadgePlacement(2, true), {
      showOnGroupHeader: false,
      showOnHumanQueueChild: true,
      count: 2,
    });
    assert.deepEqual(computeTestHubHumanBadgePlacement(2, false), {
      showOnGroupHeader: true,
      showOnHumanQueueChild: false,
      count: 2,
    });
  });
});
